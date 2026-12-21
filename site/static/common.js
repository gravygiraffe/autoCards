// Shared by every page: element helpers, the dark mode button, LaTeX and progress saving,
// plus the pieces the two study pages (cards.js and quiz.js) have in common.
// Loaded after config.js, schema.js and store.js, and before the page's own script
// (home.js, cards.js, quiz.js or new.js).

const $ = (id) => document.getElementById(id);
const $$ = (selector) => document.querySelectorAll(selector);

// The theme itself is applied by the small script in each page's <head>, before drawing.
$("theme-btn").addEventListener("click", () => {
  const dark = document.documentElement.classList.toggle("dark");
  localStorage.setItem("theme", dark ? "dark" : "light");
});

// ---- LaTeX ----
// Card and quiz text can contain LaTeX, rendered with KaTeX (static/katex/):
//   $...$    inline math
//   $$...$$  display math (centered on its own line)
//   \$       a literal dollar sign
// So that prices like "$10 and $15" stay plain text, a single $ only opens math when the
// next character isn't a space, and only closes it when the previous character isn't a
// space and the next isn't a digit.

const isSpace = (ch) => ch === undefined || /\s/.test(ch);

// Index of the "$$" closing display math that starts at `start`, or -1.
function findDisplayEnd(text, start) {
  for (let j = start; j < text.length; j++) {
    if (text[j] === "\\") j++;
    else if (text.startsWith("$$", j)) return j > start ? j : -1;
  }
  return -1;
}

// Index of the "$" closing inline math that starts at `start`, or -1.
function findInlineEnd(text, start) {
  if (isSpace(text[start]) || text[start] === "$") return -1;
  for (let j = start; j < text.length; j++) {
    if (text[j] === "\\") j++;
    else if (text[j] === "$") {
      const closes = !isSpace(text[j - 1]) && !/\d/.test(text[j + 1] ?? "");
      return closes ? j : -1;
    }
  }
  return -1;
}

// Split text into [{ text }, { math, display }, ...].
function splitMath(text) {
  const parts = [];
  let plain = "";
  let i = 0;
  while (i < text.length) {
    if (text[i] === "\\" && text[i + 1] === "$") {
      plain += "$";
      i += 2;
      continue;
    }
    if (text[i] === "$") {
      const display = text[i + 1] === "$";
      const open = display ? 2 : 1;
      const end = display ? findDisplayEnd(text, i + 2) : findInlineEnd(text, i + 1);
      if (end !== -1) {
        // Display math is already on its own line, so drop one line break on either side of it.
        if (display) plain = plain.replace(/\n$/, "");
        if (plain) parts.push({ text: plain });
        plain = "";
        parts.push({ math: text.slice(i + open, end), display });
        i = end + open;
        if (display && text[i] === "\n") i++;
        continue;
      }
    }
    plain += text[i];
    i++;
  }
  if (plain) parts.push({ text: plain });
  return parts;
}

// Use instead of el.textContent = text for anything that may contain LaTeX.
// Mistakes in the LaTeX are shown in red rather than breaking the page.
function setRichText(el, text) {
  el.replaceChildren(
    ...splitMath(text).map((part) => {
      if (part.text !== undefined) return document.createTextNode(part.text);
      const span = document.createElement("span");
      if (window.katex) {
        katex.render(part.math, span, { displayMode: part.display, throwOnError: false });
      } else {
        span.textContent = part.display ? `$$${part.math}$$` : `$${part.math}$`;
      }
      return span;
    })
  );
}

// ---- Elements ----
// h("a", { class: "tile", href, onclick }, "text", child, ...) builds an element. Text is always
// added as text, never as HTML, so it's safe for decks and quizzes pasted in by users.
function h(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value == null || value === false) continue;
    if (key === "class") node.className = value;
    else if (key === "dataset") Object.assign(node.dataset, value);
    else if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
    else node.setAttribute(key, value === true ? "" : value);
  }
  node.append(...children.flat().filter((c) => c != null && c !== false));
  return node;
}

// ---- Dialogs ----
// In-page replacements for alert(), confirm() and prompt(), styled like the import dialog.
// Each returns a promise: showAlert resolves when closed, showConfirm to true / false, and
// showPrompt to the entered text or null.

// buttons: [{ label, value, class, submit, focus }]. The one with focus (or the last) is focused. Escape resolves to `cancelValue`.
function showDialog({ title, message, buttons, input, cancelValue }) {
  return new Promise((resolve) => {
    let result = cancelValue;
    const field = input ? h("input", { type: "text", class: "input mt-3", value: input.value ?? "", "aria-label": title }) : null;
    const dialog = h(
      "dialog",
      { class: "dialog" },
      h(
        "form",
        { method: "dialog" },
        h("h2", { class: "text-lg font-semibold" }, title),
        message ? h("p", { class: "mt-3 text-sm wrap-break-word whitespace-pre-line" }, message) : null,
        field,
        h(
          "div",
          { class: "mt-5 flex flex-wrap justify-end gap-2" },
          buttons.map((b) =>
            h("button", { type: b.submit ? "submit" : "button", class: `btn btn-sm ${b.class}`, "data-focus": b.focus, onclick: b.submit ? null : () => ((result = b.value), dialog.close()) }, b.label)
          )
        )
      )
    );
    dialog.addEventListener("submit", () => (result = field ? field.value : true));
    dialog.addEventListener("close", () => {
      dialog.remove();
      resolve(result);
    });
    document.body.append(dialog);
    dialog.showModal();
    if (field) field.select();
    else (dialog.querySelector("[data-focus]") ?? dialog.querySelector("button:last-child")).focus();
  });
}

function showAlert(title, message) {
  return showDialog({ title, message, buttons: [{ label: "OK", class: "btn-primary", submit: true }] }).then(() => {});
}

// danger: true makes the confirm button red and focuses Cancel, for actions that delete things.
function showConfirm(title, message, { confirmLabel = "OK", danger = false } = {}) {
  return showDialog({
    title,
    message,
    cancelValue: false,
    buttons: [
      { label: "Cancel", class: "btn-muted", value: false, focus: danger },
      { label: confirmLabel, class: danger ? "btn-red" : "btn-primary", submit: true },
    ],
  });
}

function showPrompt(title, message, value = "", { confirmLabel = "OK" } = {}) {
  return showDialog({
    title,
    message,
    input: { value },
    cancelValue: null,
    buttons: [
      { label: "Cancel", class: "btn-muted", value: null },
      { label: confirmLabel, class: "btn-primary", submit: true },
    ],
  });
}

// "1 card", "3 cards"
const plural = (n, [one, many]) => `${n} ${n === 1 ? one : many}`;

// Save `data` as a pretty-printed JSON file in the user's downloads.
function downloadJSON(filename, data) {
  const blob = new Blob([JSON.stringify(data, null, 4) + "\n"], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  h("a", { href: url, download: filename }).click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// ---- Progress ----
// Progress is kept by the store (static/store.js): in localStorage, or in cards/progress.json
// and questions/progress.json through app.py.

// The study pages show #save-error while progress can't be loaded or saved.
function showSaveError(failed) {
  $("save-error").classList.toggle("hidden", !failed);
}

// Save a single change (see applyUpdate in store.js for the formats). Pages update their
// own copy of the progress right away rather than waiting for this.
async function saveProgress(kind, update) {
  try {
    await Store.updateProgress(kind, update);
    showSaveError(false);
  } catch {
    showSaveError(true);
  }
}

// A quiz question's saved entry is the list of option keys picked, so its result is
// worked out against the question's current answers.
// Returns "correct", "incorrect" or undefined (not answered).
function quizResult(q, saved) {
  if (!Array.isArray(saved)) return undefined;
  const picked = new Set(saved);
  const right = picked.size === q.correct.length && q.correct.every((k) => picked.has(k));
  return right ? "correct" : "incorrect";
}

// ---- Study pages ----
function goHome() {
  location.href = $("back-btn").href;
}

// Load the deck ("cards") or quiz ("quizzes") named in the URL (?deck=<id> or ?quiz=<id>),
// show its title, and record that it was opened. Goes back home if it's missing or broken;
// the home page lists broken ones under "Problems".
async function loadStudyItem(kind) {
  const param = kind === "cards" ? "deck" : "quiz";
  const id = new URLSearchParams(location.search).get(param) ?? "";
  let item = null;
  try {
    const data = await Store.getItem(kind, id);
    if (data) item = normalizeItem(kind, data, id);
  } catch {
    // handled below
  }
  if (!item) {
    location.replace("./");
    return null;
  }
  document.title = `${item.title} · autoCards`;
  $("study-title").textContent = item.title;
  $("study-title").title = item.title;
  Store.markOpened(kind, id).catch(() => {});
  return item;
}

if ($("save-error")) {
  $("save-error").textContent =
    Store.mode === "server"
      ? "Couldn't save progress \u2014 is app.py still running?"
      : "Couldn't save progress \u2014 this browser's storage may be full or turned off.";
}

// Fisher-Yates shuffle, in place.
function shuffleInPlace(items) {
  for (let i = items.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [items[i], items[j]] = [items[j], items[i]];
  }
}

// Highlight the .filter-btn whose data-filter matches (styled through aria-pressed).
// `root` limits it to one group, for pages with more than one.
function highlightFilter(value, root = document) {
  root.querySelectorAll(".filter-btn").forEach((btn) => btn.setAttribute("aria-pressed", String(btn.dataset.filter === value)));
}

// ---- Segmented progress bar ----
// #progress-bar has one segment per card / question, with the current one drawn taller,
// and #progress shows the position as "3 / 20".
const SEGMENT_CURRENT = "bg-slate-400 dark:bg-neutral-400";
const SEGMENT_EMPTY = "bg-slate-200 dark:bg-neutral-700";

// Shrink the gaps on long bars so the segments still fit.
function segmentGap(total) {
  if (total > 100) return "0px";
  if (total > 40) return "1px";
  return "3px";
}

//   total:      number of segments
//   index:      the current position (may equal total once a round is finished)
//   colorOf:    (i) => color classes for segment i
//   emptyColor: color of the single full-width bar shown when there are no segments
function renderProgressBar({ total, index, colorOf, emptyColor }) {
  const bar = $("progress-bar");
  const position = Math.min(index + 1, total);
  $("progress").textContent = `${position} / ${total}`;
  if (!total) {
    bar.replaceChildren(Object.assign(document.createElement("span"), { className: `h-2 flex-1 rounded-full ${emptyColor}` }));
    return;
  }

  bar.style.gap = segmentGap(total);
  // Only rebuild the segment elements when the number of segments changes.
  if (bar.children.length !== total) {
    bar.replaceChildren(...Array.from({ length: total }, () => document.createElement("span")));
  }
  const shape = total > 100 ? "" : "rounded-full";
  [...bar.children].forEach((segment, i) => {
    const height = i === index ? "h-3.5" : "h-2";
    segment.className = `min-w-0 flex-1 transition-all duration-200 ${shape} ${height} ${colorOf(i)}`;
  });
  bar.setAttribute("aria-valuemin", "1");
  bar.setAttribute("aria-valuemax", String(total));
  bar.setAttribute("aria-valuenow", String(position));
}

// Click a segment to jump to it, or drag along the bar to scrub through them.
// count() is the current number of segments; jumpTo(i, animated) moves there.
function enableScrubbing(count, jumpTo) {
  const bar = $("progress-bar");
  let scrubbing = false;

  // Which segment a point on the bar corresponds to (works in the gaps between segments too).
  const indexAt = (clientX) => {
    const rect = bar.getBoundingClientRect();
    const i = Math.floor(((clientX - rect.left) / rect.width) * count());
    return Math.max(0, Math.min(count() - 1, i));
  };

  bar.addEventListener("pointerdown", (e) => {
    if (!count()) return;
    scrubbing = true;
    bar.setPointerCapture(e.pointerId);
    jumpTo(indexAt(e.clientX), true);
  });
  bar.addEventListener("pointermove", (e) => {
    if (scrubbing) jumpTo(indexAt(e.clientX), false);
  });
  bar.addEventListener("pointerup", () => (scrubbing = false));
  bar.addEventListener("pointercancel", () => (scrubbing = false));
}
