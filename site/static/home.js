// Home page: builds the deck and quiz tiles from the store, lists any that couldn't be
// loaded under "Problems", and handles export / import and each tile's menu
// (edit, rename, export, delete).

const KINDS = {
  cards: {
    list: "deck-list",
    page: "cards?deck=",
    section: "flashcards",
    noun: "deck",
    count: (item) => item.cards.length,
    unit: ["card", "cards"],
    folder: "cards",
    badColor: "bg-amber-400",
  },
  quizzes: {
    list: "quiz-list",
    page: "quiz?quiz=",
    section: "quizzes",
    noun: "quiz",
    count: (item) => item.questions.length,
    unit: ["question", "questions"],
    folder: "questions",
    badColor: "bg-red-500",
  },
};

const DAY = 24 * 60 * 60 * 1000;

// ---- Sorting and grouping ----

// Most recently opened first. Never-opened items follow, newest date first, and items
// without a valid date come last, sorted by title.
function sortByLastOpened(items, opened) {
  const rank = (item) => {
    const when = opened[item.id];
    if (isNumber(when)) return [0, -when];
    const date = parseDate(item.date);
    if (date) return [1, -date.getTime()];
    return [2, 0];
  };
  const byTitle = (a, b) => (a.title.toLowerCase() < b.title.toLowerCase() ? -1 : a.title.toLowerCase() > b.title.toLowerCase() ? 1 : 0);
  return [...items].sort(byTitle).sort((a, b) => {
    const [ra, rb] = [rank(a), rank(b)];
    return ra[0] - rb[0] || ra[1] - rb[1];
  });
}

// Split items into month groups by their date, newest month first, with undated items in
// a final "No date" group: [{ key: "2026-12", label: "December 2026", items: [...] }, ...]
function groupByMonth(items) {
  const months = new Map();
  const undated = { key: "none", label: "No date", items: [] };
  for (const item of items) {
    const date = parseDate(item.date);
    if (!date) {
      undated.items.push(item);
      continue;
    }
    const key = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
    if (!months.has(key)) {
      months.set(key, { key, label: date.toLocaleString("en-US", { month: "long", year: "numeric" }), items: [] });
    }
    months.get(key).items.push(item);
  }
  const groups = [...months.values()].sort((a, b) => (a.key < b.key ? 1 : -1));
  if (undated.items.length) groups.push(undated);
  return groups;
}

// ---- Stats ----

function deckStats(deck, progress) {
  const marks = progress[deck.id] ?? {};
  let got = 0;
  let learning = 0;
  for (const c of deck.cards) {
    if (marks[c.front] === "got") got++;
    else if (marks[c.front] === "learning") learning++;
  }
  return { good: got, bad: learning, text: `${got} got it · ${learning} still learning` };
}

function quizStats(quiz, progress) {
  const answers = progress[quiz.id] ?? {};
  let correct = 0;
  let incorrect = 0;
  for (const q of quiz.questions) {
    const result = quizResult(q, answers[q.prompt]);
    if (result === "correct") correct++;
    else if (result === "incorrect") incorrect++;
  }
  return { good: correct, bad: incorrect, text: `${correct} correct · ${incorrect} incorrect` };
}

// ---- Tiles ----

function svgIcon(paths, className, strokeWidth = 2) {
  const NS = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(NS, "svg");
  svg.setAttribute("class", className);
  svg.setAttribute("fill", "none");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", String(strokeWidth));
  for (const d of paths) {
    const path = document.createElementNS(NS, "path");
    path.setAttribute("stroke-linecap", "round");
    path.setAttribute("stroke-linejoin", "round");
    path.setAttribute("d", d);
    svg.append(path);
  }
  return svg;
}

function tile(kind, item, stats) {
  const k = KINDS[kind];
  const total = k.count(item) || 1;
  const link = h(
    "a",
    { href: k.page + encodeURIComponent(item.id), class: "tile" },
    h("span", { class: "tile-title", title: item.title }, item.title),
    h("span", { class: "tile-meta" }, h("span", {}, plural(k.count(item), k.unit)), item.date ? h("span", {}, item.date) : null),
    h(
      "span",
      { class: "tile-bar" },
      h("span", { class: "bg-emerald-500", style: `width: ${(stats.good / total) * 100}%` }),
      h("span", { class: k.badColor, style: `width: ${(stats.bad / total) * 100}%` })
    ),
    h("span", { class: "tile-stats" }, stats.text)
  );

  const menu = h(
    "details",
    { class: "tile-menu" },
    h("summary", { class: "tile-menu-btn", "aria-label": `Actions for ${item.title}` }, svgIcon(["M5 12h.01M12 12h.01M19 12h.01"], "size-5", 3.5)),
    h(
      "div",
      { class: "menu" },
      h("button", { type: "button", class: "menu-item", onclick: () => editItem(kind, item) }, "Edit"),
      h("button", { type: "button", class: "menu-item", onclick: () => renameItem(kind, item) }, "Rename"),
      h("button", { type: "button", class: "menu-item", onclick: () => exportItem(kind, item) }, "Export"),
      h("button", { type: "button", class: "menu-item menu-item-danger", onclick: () => deleteItem(kind, item) }, "Delete")
    )
  );
  return h("li", { class: "relative" }, link, menu);
}

// Collapsible month dropdowns. Collapsed state is remembered per month in localStorage;
// until a month is toggled, only the newest one starts open.
function setCollapsed(btn, list, collapsed) {
  btn.setAttribute("aria-expanded", String(!collapsed));
  btn.querySelector(".chevron").classList.toggle("-rotate-90", collapsed);
  list.hidden = collapsed;
}

function monthGroup(kind, group, first, stats) {
  const section = `${KINDS[kind].section}-${group.key}`;
  const list = h("ul", { id: section, class: "tile-grid" }, group.items.map((item) => tile(kind, item, stats(item))));
  const btn = h(
    "button",
    { type: "button", class: "month-toggle", "aria-controls": section },
    svgIcon(["m6 9 6 6 6-6"], "chevron size-4 transition-transform"),
    group.label,
    h("span", { class: "month-count" }, String(group.items.length))
  );
  const key = `collapsed-${section}`;
  setCollapsed(btn, list, (localStorage.getItem(key) ?? (first ? "0" : "1")) === "1");
  btn.addEventListener("click", () => {
    const collapsed = btn.getAttribute("aria-expanded") === "true";
    setCollapsed(btn, list, collapsed);
    localStorage.setItem(key, collapsed ? "1" : "0");
  });
  return h("div", { class: "month-group" }, h("h3", { class: "mb-3" }, btn), list);
}

function emptyMessage(kind) {
  const k = KINDS[kind];
  if (Store.mode === "server") {
    return h("p", { class: "muted text-center" }, `No ${k.noun === "deck" ? "decks" : "quizzes"} found. Add JSON files to the `, h("code", {}, k.folder), " folder and refresh, or use + New.");
  }
  return h("p", { class: "muted text-center" }, `No ${k.noun === "deck" ? "decks" : "quizzes"} yet. Make one with + New, or import an export file.`);
}

// ---- Rendering ----

let items = { cards: [], quizzes: [] }; // the normalized decks and quizzes on the page

function problemLabel(kind, id) {
  if (Store.mode === "server") return `${KINDS[kind].folder}/${id}.json`;
  return `${KINDS[kind].noun === "deck" ? "Deck" : "Quiz"} ${quote(id)}`;
}

async function renderHome() {
  let loaded;
  try {
    loaded = await Promise.all([
      Store.listItems("cards"),
      Store.listItems("quizzes"),
      Store.getProgress("cards").catch(() => ({})),
      Store.getProgress("quizzes").catch(() => ({})),
      Store.getLastOpened().catch(() => ({ cards: {}, quizzes: {} })),
    ]);
  } catch {
    const message = Store.mode === "server" ? "Couldn't load decks and quizzes. Is app.py still running?" : "Couldn't read this browser's storage.";
    $("deck-list").replaceChildren(h("p", { class: "save-error" }, message));
    $("quiz-list").replaceChildren();
    return;
  }
  const [rawDecks, rawQuizzes, cardProgress, quizProgress, opened] = loaded;
  const problems = [];

  const prepare = (kind, raw) => {
    const good = [];
    for (const entry of [...raw].sort((a, b) => (a.id < b.id ? -1 : 1))) {
      if (entry.error) {
        problems.push(`${problemLabel(kind, entry.id)}: ${entry.error}`);
        continue;
      }
      try {
        const item = normalizeItem(kind, entry.data, entry.id);
        good.push(item);
        for (const warning of itemWarnings(kind, entry.data, item)) problems.push(`${problemLabel(kind, entry.id)} (warning): ${warning}`);
      } catch (e) {
        problems.push(`${problemLabel(kind, entry.id)}: ${e.message}`);
      }
    }
    return sortByLastOpened(good, opened[kind] ?? {});
  };
  items = { cards: prepare("cards", rawDecks), quizzes: prepare("quizzes", rawQuizzes) };

  $("problems").classList.toggle("hidden", !problems.length);
  $("problem-list").replaceChildren(...problems.map((text) => h("li", {}, text)));

  const statsFor = { cards: (d) => deckStats(d, cardProgress), quizzes: (q) => quizStats(q, quizProgress) };
  for (const kind of ["cards", "quizzes"]) {
    const list = items[kind];
    const groups = groupByMonth(list);
    $(KINDS[kind].list).replaceChildren(...(list.length ? groups.map((g, i) => monthGroup(kind, g, i === 0, statsFor[kind])) : [emptyMessage(kind)]));
  }
  renderExportReminder();
}

// ---- Tile menu actions ----

// Only one menu open at a time, and a click anywhere else closes it.
document.addEventListener("click", (e) => {
  $$(".tile-menu[open]").forEach((menu) => {
    if (!menu.contains(e.target) || e.target.closest(".menu-item")) menu.open = false;
  });
});

// Opens the builder's manual editor with the deck or quiz filled in.
function editItem(kind, item) {
  location.href = `new?type=${kind === "cards" ? "cards" : "quiz"}&edit=${encodeURIComponent(item.id)}`;
}

async function renameItem(kind, item) {
  const title = (await showPrompt("Rename", `New title for "${item.title}":`, item.title, { confirmLabel: "Rename" }))?.trim();
  if (!title || title === item.title) return;
  try {
    const data = await Store.getItem(kind, item.id);
    if (!data) throw new Error("it no longer exists");
    // Keep "title" first in the file.
    const { title: _old, ...rest } = data;
    await Store.saveItem(kind, item.id, { title, ...rest });
  } catch (e) {
    await showAlert("Couldn't rename", `Couldn't rename "${item.title}": ${e.message}`);
  }
  renderHome();
}

async function exportItem(kind, item) {
  try {
    const data = await Store.getItem(kind, item.id);
    if (data) downloadJSON(`${item.id}.json`, data);
  } catch (e) {
    showAlert("Couldn't export", `Couldn't export "${item.title}": ${e.message}`);
  }
}

async function deleteItem(kind, item) {
  const where = Store.mode === "server" ? ` This deletes ${problemLabel(kind, item.id)}.` : "";
  const ok = await showConfirm(`Delete "${item.title}"?`, `This deletes it and its progress, and can't be undone.${where}`, { confirmLabel: "Delete", danger: true });
  if (!ok) return;
  try {
    await Store.deleteItem(kind, item.id);
    const group = kind === "cards" ? "deck" : "quiz";
    await Store.updateProgress(kind, { [group]: item.id, reset: true });
  } catch (e) {
    await showAlert("Couldn't delete", `Couldn't delete "${item.title}": ${e.message}`);
  }
  renderHome();
}

// ---- Export ----

function exportFilename(prefix = "autocards") {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  return `${prefix}-${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}.json`;
}

async function exportEverything(prefix) {
  const data = await Store.exportAll();
  downloadJSON(exportFilename(prefix), data);
  localStorage.setItem(LAST_EXPORTED_KEY, String(Date.now()));
  renderExportReminder();
}

// In Website mode the export file is the only backup, so nudge the user when it's been a while.
function renderExportReminder() {
  const reminder = $("export-reminder");
  const hasItems = items.cards.length + items.quizzes.length > 0;
  reminder.classList.toggle("hidden", Store.mode !== "local" || !hasItems);
  const last = Number(localStorage.getItem(LAST_EXPORTED_KEY)) || 0;
  const days = Math.floor((Date.now() - last) / DAY);
  let text;
  if (!last) text = "Not exported yet";
  else if (days === 0) text = "Last exported today";
  else text = `Last exported ${plural(days, ["day", "days"])} ago`;
  reminder.querySelector(".notice-text").textContent = text;
  reminder.title = "Your decks only live in this browser, so export now and then to keep a backup.";
  reminder.dataset.level = !last ? "error" : days >= 7 ? "warning" : "info";
}

$("export-btn").addEventListener("click", () => exportEverything().catch((e) => showAlert("Couldn't export", e.message)));

// ---- Import ----

let pendingImport = null; // the checked export data waiting for Merge / Replace

function summarizeImport(data) {
  const lines = [];
  for (const [kind, key] of Object.entries(EXPORT_ITEMS)) {
    const ids = Object.keys(data[key]);
    const existing = new Set(items[kind].map((i) => i.id));
    const overwritten = ids.filter((id) => existing.has(id)).length;
    const removed = items[kind].filter((i) => !(i.id in data[key])).length;
    const name = kind === "cards" ? ["deck", "decks"] : ["quiz", "quizzes"];
    lines.push(
      `${plural(ids.length, name)} in the file: ${ids.length - overwritten} new, ${overwritten} already here.` +
        (removed ? ` Replace everything would delete the other ${plural(removed, name)}.` : "")
    );
  }
  const progressCount = Object.keys(data.progress.cards).length + Object.keys(data.progress.quizzes).length;
  lines.push(`Progress for ${plural(progressCount, ["deck or quiz", "decks and quizzes"])}, plus the settings (theme, Track learning, open months).`);
  return lines;
}

function openImportDialog(lines, { canImport }) {
  $("import-body").replaceChildren(...lines.map((line) => h("p", {}, line)));
  if (canImport) {
    $("import-body").append(
      h(
        "p",
        { class: "muted" },
        "Merge adds the decks and quizzes in the file, replacing ones with the same id, and adds its progress to yours. " +
          "Replace everything first downloads a backup of what's here now, then deletes it all" +
          (Store.mode === "server" ? ", including the files in cards/ and questions/," : "") +
          " and loads only what's in the file."
      )
    );
  }
  $("import-merge").classList.toggle("hidden", !canImport);
  $("import-replace").classList.toggle("hidden", !canImport);
  $("import-cancel").textContent = canImport ? "Cancel" : "Close";
  $("import-dialog").showModal();
}

$("import-btn").addEventListener("click", () => $("import-file").click());

$("import-file").addEventListener("change", async (e) => {
  const file = e.target.files[0];
  e.target.value = "";
  if (!file) return;
  let raw;
  try {
    raw = JSON.parse(await file.text());
  } catch (err) {
    return openImportDialog([`${file.name} isn't valid JSON: ${err.message}`], { canImport: false });
  }
  const { data, problems } = checkExport(raw);
  if (problems.length) {
    const shown = problems.slice(0, 10);
    if (problems.length > shown.length) shown.push(`...and ${problems.length - shown.length} more.`);
    return openImportDialog([`Nothing was imported, because ${file.name} has problems:`, ...shown], { canImport: false });
  }
  pendingImport = data;
  openImportDialog([`From ${file.name}:`, ...summarizeImport(data)], { canImport: true });
});

async function runImport(mode) {
  const data = pendingImport;
  if (!data) return;
  if (mode === "replace") {
    // Only one modal can be on top, so hide the import dialog while asking.
    $("import-dialog").close();
    const ok = await showConfirm("Replace everything?", "A backup of your current data will be downloaded first.", { confirmLabel: "Replace everything", danger: true });
    if (!ok) return $("import-dialog").showModal();
  }
  $("import-dialog").close();
  pendingImport = null;
  try {
    if (mode === "replace") await exportEverything("autocards-backup");
    await Store.importAll(data, mode);
  } catch (e) {
    await showAlert("Import failed", e.message);
  }
  // The import may have changed the theme.
  document.documentElement.classList.toggle("dark", localStorage.getItem("theme") ? localStorage.getItem("theme") === "dark" : matchMedia("(prefers-color-scheme: dark)").matches);
  renderHome();
}

$("import-merge").addEventListener("click", () => runImport("merge"));
$("import-replace").addEventListener("click", () => runImport("replace"));
$("import-cancel").addEventListener("click", () => {
  pendingImport = null;
  $("import-dialog").close();
});

// ---- Start ----
$("mode-badge").querySelector(".mode-text").textContent = Store.mode === "server" ? "Flask mode: data is saved in cards/ and questions/" : "Website mode: data is saved in this browser";
$("mode-badge").dataset.mode = Store.mode;
// Clicking the badge shows or hides what the two modes are, under the toolbar.
$("mode-info").textContent =
  "autoCards can run in two modes with the same features. " +
  "Website mode is online and keeps your decks, quizzes, and progress in this browser's storage. " +
  "Flask mode runs offline using a python program but makes saved data more accessible.";
$("mode-badge").addEventListener("click", (e) => {
  const open = !$("mode-info").classList.toggle("hidden");
  e.currentTarget.setAttribute("aria-expanded", String(open));
});
// If the buttons don't fit next to the badges, show the mode info between them instead of under the buttons.
function updateToolbarStacking() {
  const toolbar = $("toolbar-badges").parentElement;
  delete toolbar.dataset.stacked;
  const badges = $("toolbar-badges");
  if ($("toolbar-buttons").offsetTop >= badges.offsetTop + badges.offsetHeight) toolbar.dataset.stacked = "";
}
const toolbarObserver = new ResizeObserver(updateToolbarStacking);
toolbarObserver.observe($("toolbar-badges").parentElement);
toolbarObserver.observe($("toolbar-badges"));
Store.onChange(renderHome);
renderHome();
