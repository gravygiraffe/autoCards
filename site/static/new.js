// Builder page: turns a short description into a prompt for an AI chat, then checks the
// JSON reply and saves it as a new deck or quiz, or adds it to an existing one. In manual
// mode the cards or questions are typed into editors instead. With ?edit=<id> the manual
// editors are filled with an existing deck or quiz, and saving replaces its contents.
//
// The rules in the prompts match ADDING_CARDS.md and ADDING_QUESTIONS.md (the versions for
// agents that write the files directly). Change both together.

const KIND_NAMES = {
  cards: { item: ["card", "cards"], whole: "deck", label: "Number of cards", newLabel: "New deck" },
  quizzes: { item: ["question", "questions"], whole: "quiz", label: "Number of questions", newLabel: "New quiz" },
};

let kind = "cards";
let mode = "ai";
let existing = { cards: [], quizzes: [] }; // [{ id, title, data }] that load without errors
let checked = null;                         // the last reply that passed the check: { data, item }
let lastProblems = [];                      // its errors and warnings, for the fix-up prompt
let editing = null;                         // { id, title } of the deck or quiz being edited

// ---- Prompt text ----

const JSON_RULE =
  "- It must be valid JSON: escape double quotes inside text as \\\", and write a line break inside text as \\n.";

const REPLY_RULE =
  "Reply with only the JSON object and nothing else: no explanation before or after it, and no code fences. Use exactly this format:";

function mathRules(where) {
  return [
    "",
    "Math (LaTeX):",
    `- ${where} can contain LaTeX, rendered with KaTeX: $...$ for inline math and $$...$$ for display math (centered on its own line). Write \\\\$ for a literal dollar sign next to math or in text that might be mistaken for math; plain prices like $10 million are fine as they are.`,
    "- Because the reply is JSON, every backslash in LaTeX must be doubled: write \\\\frac{1}{2}, not \\frac{1}{2}. A single backslash either breaks the JSON or silently changes the text (\\f, \\n, \\t, \\b and \\r are JSON escapes, so \\frac would turn into a form feed followed by \"rac\").",
    "- Inline fractions are drawn small, as in normal LaTeX. Use \\\\dfrac for full-size ones.",
    "- Only use math where it helps; don't wrap ordinary numbers or words in $.",
  ];
}

const GRAPH_RULES = [
  "",
  "Graphs of functions:",
  "- A question can show a graph under its prompt: add \"graph\" to the question. An option can show a graph too: write it as an object with \"text\" and/or \"graph\" instead of a string, e.g. \"a\": {\"graph\": \"1/(x^2-4)\"} or \"d\": {\"text\": \"None of these\", \"graph\": \"-1/(x^2-4)\"}.",
  "- A graph is one function (\"graph\": \"x^2\"), a list of functions drawn together (\"graph\": [\"sin(x)\", \"cos(x)\"]), or an object with more settings:",
  "  \"graph\": {\"functions\": [\"x^2\", {\"fn\": \"1/x\", \"label\": \"$\\\\frac{1}{x}$\", \"domain\": [0, 10]}], \"x\": [-6.2832, 6.2832], \"y\": [-3, 3], \"pi_ticks\": true}",
  "  - functions: each is a string, or an object with fn (the function), an optional label (shown in a legend, can contain LaTeX) and an optional domain ([low, high], to only draw that part)",
  "  - x: the x range as [low, high]. Defaults to [-10, 10]",
  "  - y: the y range. If left out, it's chosen to fit the functions. The automatic range cuts off asymptotes but not fast-growing functions like e^x, so set y when one function's values are much larger than another's",
  "  - pi_ticks: true labels the x axis in multiples of π. Use it for trig functions",
  "- Functions are written in plain math notation, not LaTeX, with x as the variable: + - * / ^ and parentheses; implied multiplication like 2x, 3(x+1) or x sin(x); |x| or abs(x); the constants pi and e; and the functions sin cos tan sec csc cot asin acos atan sinh cosh tanh exp ln log log2 sqrt cbrt abs floor ceil round sign min max, always with parentheses. Trig uses radians, log is base 10 and ln is the natural log. Write sin(x)^2, not sin^2(x).",
  "- Options that are graphs are shown two to a row, so keep them simple and give them the same x range. Don't add a label to option graphs if it would give the answer away.",
];

// Texts already in the deck or quiz being added to, so the AI doesn't repeat them.
function existingRule(target, noun) {
  if (!target) return [];
  const texts = kind === "cards" ? target.item.cards.map((c) => c.front) : target.item.questions.map((q) => q.prompt);
  if (!texts.length) return [];
  const shown = texts.slice(0, 200);
  return [`- These ${noun} already exist, so don't repeat them:`, ...shown.map((t) => `  - ${t.replace(/\s+/g, " ")}`)];
}

function titleRule(noun) {
  if (selectedTarget()) return [];
  const title = $("title").value.trim();
  return [title ? `- Use the title ${quote(title)}.` : `- Give the ${noun} a short, descriptive title.`];
}

// The requested count is free text: "20", "15-20", "around 30", or empty to let the AI choose.
function countRule(n, [one, many]) {
  if (!n) return `- Choose a sensible number of ${many} for the material.`;
  if (/^\d+$/.test(n)) return `- Make exactly ${plural(Number(n), [one, many])}.`;
  return `- Make ${n} ${many}.`;
}

function buildCardsPrompt(n, description, target) {
  return [
    `Make a deck of ${n ? `${n} ` : ""}flashcards about the following:`,
    "",
    description || "(describe the topic here)",
    "",
    REPLY_RULE,
    "{",
    '    "title": "Deck title",',
    '    "cards": {',
    '        "front": "back",',
    '        "front": "back"',
    "    }",
    "}",
    "",
    "Rules:",
    countRule(n, ["card", "cards"]),
    "- Unless the description above says otherwise, make the cards in the style of term and definition instead of question and answer.",
    "- Keep the back of each card short, about 1–3 sentences.",
    "- Every card front must be unique.",
    ...titleRule("deck"),
    JSON_RULE,
    ...existingRule(target, "card fronts"),
    ...($("math").checked ? mathRules("Card fronts and backs") : []),
  ].join("\n");
}

function buildQuizPrompt(n, description, target) {
  // "any" lets the AI pick the number of options per question, so the examples show 4 and 3.
  const anyCount = $("option-count").value === "any";
  const keys = [...OPTION_KEYS.slice(0, anyCount ? 4 : Number($("option-count").value))];
  const secondKeys = anyCount ? keys.slice(0, 3) : keys;
  const lastKey = secondKeys[secondKeys.length - 1];
  const multi = $("multi").checked;
  const example = (exampleKeys, correct, why) => [
    "        {",
    '            "prompt": "Question text",',
    ...exampleKeys.map((k) => `            "${k}": "option",`),
    `            "correct": [${correct.map((k) => `"${k}"`).join(", ")}],`,
    `            "explanation": "${why}"`,
    "        }",
  ];
  return [
    `Make a multiple choice quiz of ${n ? `${n} ` : ""}questions about the following:`,
    "",
    description || "(describe the topic here)",
    "",
    REPLY_RULE,
    "{",
    '    "title": "Quiz title",',
    '    "questions": [',
    ...example(keys, ["b"], "Why b is correct").map((line) => (line === "        }" ? "        }," : line)),
    ...(multi ? example(secondKeys, ["a", "c"], "Why a and c are correct") : example(secondKeys, [lastKey], `Why ${lastKey} is correct`)),
    "    ]",
    "}",
    "",
    "Rules:",
    countRule(n, ["question", "questions"]),
    anyCount
      ? "- Give each question as many options as suits it, from 2 to 10, using lowercase keys in order from a (a, b, c, ...). The number of options can differ between questions."
      : `- Give each question ${keys.length} options, using the lowercase keys ${keys.join(", ")}.`,
    "- Make the wrong options plausible, and vary which letter holds the correct answer.",
    multi
      ? '- A question can have more than one correct answer. "correct" lists the letters of every correct option, and the user must pick exactly those (they\'re told to "Select all that apply"). Use this for some of the questions where it fits.'
      : '- Every question has exactly one correct answer, so "correct" is a list with one letter.',
    "- Give every question a short explanation (1–3 sentences) of why the correct answer is right. Where it helps, briefly say why a tempting wrong option is wrong. Don't just restate the answer, and refer to options by their content rather than their letter.",
    "- Every prompt must be unique.",
    ...titleRule("quiz"),
    JSON_RULE,
    ...existingRule(target, "question prompts"),
    ...($("graphs").checked ? GRAPH_RULES : []),
    ...($("math").checked || $("graphs").checked ? mathRules("Prompts, options and explanations") : []),
  ].join("\n");
}

// The count as typed, without a trailing "cards" or "questions" ("about 30 cards" -> "about 30").
function requestedCount() {
  return $("count").value.trim().replace(/\s+/g, " ").replace(/\s*(flash)?(cards?|questions?)$/i, "");
}

// The [low, high] a requested count allows, or null when it can't be checked ("around 30").
function countRange(text) {
  let m;
  if ((m = /^(\d+)$/.exec(text))) return [Number(m[1]), Number(m[1])];
  if ((m = /^(?:between )?(\d+) ?(?:-|–|to|and) ?(\d+)$/i.exec(text))) {
    const [a, b] = [Number(m[1]), Number(m[2])];
    return [Math.min(a, b), Math.max(a, b)];
  }
  if ((m = /^(?:at least (\d+)|(\d+) ?(?:\+|or more))$/i.exec(text))) return [Number(m[1] ?? m[2]), Infinity];
  if ((m = /^(?:at most|up to|no more than) (\d+)$/i.exec(text))) return [1, Number(m[1])];
  return null;
}

function updatePrompt() {
  const description = $("description").value.trim();
  const target = selectedTarget();
  const n = requestedCount();
  $("prompt").value = kind === "cards" ? buildCardsPrompt(n, description, target) : buildQuizPrompt(n, description, target);
}

// ---- Form ----

function selectedTarget() {
  // Manual mode always makes a new one; existing ones are changed with Edit on the home page.
  if (editing || mode === "manual") return null;
  const id = $("target").value;
  return id ? existing[kind].find((e) => e.id === id) : null;
}

function renderTargets() {
  const names = KIND_NAMES[kind];
  const current = $("target").value;
  $("target").replaceChildren(
    h("option", { value: "" }, names.newLabel),
    ...existing[kind].map((e) => h("option", { value: e.id }, `Add to: ${e.item.title}`))
  );
  if (existing[kind].some((e) => e.id === current)) $("target").value = current;
}

function setKind(value) {
  kind = value;
  highlightFilter(kind, $("kind-group"));
  $("count-label").textContent = KIND_NAMES[kind].label;
  $("quiz-options").classList.toggle("hidden", kind !== "quizzes");
  $("reply").placeholder = kind === "cards" ? '{"title": ..., "cards": {...}}' : '{"title": ..., "questions": [...]}';
  renderTargets();
  onTargetChange();
  if ($("reply").value.trim()) checkReply();
}

// "ai" (describe it, copy the prompt, paste the reply) or "manual" (type it in).
function setMode(value) {
  mode = value;
  const manual = mode === "manual";
  highlightFilter(mode, $("mode-group"));
  $$("[data-ai-only]").forEach((el) => el.classList.toggle("hidden", manual));
  $("ai-steps").classList.toggle("hidden", manual);
  $("manual-steps").classList.toggle("hidden", !manual);
  $("step1-title").textContent = editing ? "Details" : manual ? "Choose what to make" : "Describe it";
  $("title-hint").textContent = manual ? "" : "(optional, otherwise the AI picks one)";
  onTargetChange();
}

function onTargetChange() {
  $("title-field").classList.toggle("hidden", Boolean(selectedTarget()));
  updatePrompt();
  updateManual();
}

$("kind-group").querySelectorAll(".filter-btn").forEach((btn) => btn.addEventListener("click", () => setKind(btn.dataset.filter)));
$("mode-group").querySelectorAll(".filter-btn").forEach((btn) => btn.addEventListener("click", () => setMode(btn.dataset.filter)));
$("target").addEventListener("change", () => {
  onTargetChange();
  if (checked) checkReply();
});
$("request-form").addEventListener("input", updatePrompt);
$("request-form").addEventListener("submit", (e) => e.preventDefault());

async function copyText(text, button) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    // Older browsers, or a page that isn't served over https / localhost.
    const area = h("textarea", { class: "fixed opacity-0" });
    area.value = text;
    document.body.append(area);
    area.select();
    document.execCommand("copy");
    area.remove();
  }
  const label = button.textContent;
  button.textContent = "Copied!";
  setTimeout(() => (button.textContent = label), 1500);
}

$("copy-prompt").addEventListener("click", (e) => copyText($("prompt").value, e.currentTarget));

// ---- Checking the reply ----

// AI replies often wrap the JSON in ```json fences or add a sentence around it.
function extractJSON(text) {
  const fenced = /```(?:json)?\s*\n([\s\S]*?)```/i.exec(text);
  if (fenced) text = fenced[1];
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  return start !== -1 && end > start ? text.slice(start, end + 1) : text.trim();
}

// Double the single backslashes in front of LaTeX commands (\frac -> \\frac), leaving real
// JSON escapes alone: \" \\ \/, \n before a capital letter or space, and \uXXXX.
function fixBackslashes(text) {
  return text.replace(/\\(\\|[a-zA-Z]+)?/g, (match, after = "") => {
    if (after === "\\" || after.length < 2) return match;
    if (/^n[A-Z]/.test(after) || /^u[0-9a-fA-F]{4}/.test(after)) return match;
    return "\\" + match;
  });
}

function showList(id, messages) {
  $(id).replaceChildren(...messages.map((m) => h("li", {}, m)));
  $(id).classList.toggle("hidden", !messages.length);
}

// Short previews of the first few items, with LaTeX rendered.
function renderPreview(item) {
  const entries = kind === "cards" ? item.cards.map((c) => [c.front, c.back]) : item.questions.map((q) => [q.prompt, q.options.filter((o) => q.correct.includes(o.key)).map((o) => o.text || "(graph)").join(" · ")]);
  const shown = entries.slice(0, 5).map(([main, detail]) => {
    const a = h("span", { class: "font-medium" });
    const b = h("span", { class: "muted block text-xs" });
    setRichText(a, main);
    setRichText(b, detail);
    return h("li", {}, a, b);
  });
  if (entries.length > shown.length) shown.push(h("li", { class: "muted list-none" }, `…and ${entries.length - shown.length} more`));
  $("preview-items").replaceChildren(...shown);
}

function checkReply() {
  const text = $("reply").value;
  const errors = [];
  const warnings = [];
  checked = null;
  $("save-error").classList.add("hidden");

  let data = null;
  const json = extractJSON(text);
  if (!json) {
    errors.push("Paste the AI's reply above first.");
  } else {
    try {
      data = JSON.parse(json);
    } catch (e) {
      errors.push(`The reply isn't valid JSON: ${e.message}`);
      if (/escape/i.test(e.message) || /\\[a-zA-Z]{2,}/.test(json)) errors.push("This is often caused by LaTeX backslashes that weren't doubled. Try \"Fix LaTeX backslashes\".");
    }
  }

  let item = null;
  if (data) {
    const other = kind === "cards" ? "questions" : "cards";
    if (isPlainObject(data) && other in data && !((kind === "cards" ? "cards" : "questions") in data)) {
      errors.push(`This looks like a ${kind === "cards" ? "quiz" : "flashcard deck"}. Switch the type in step 1 to save it as one.`);
    } else {
      try {
        item = normalizeItem(kind, data, "new");
        const count = kind === "cards" ? item.cards.length : item.questions.length;
        if (!count) errors.push(`The reply doesn't have any ${KIND_NAMES[kind].item[1]}.`);
        warnings.push(...itemWarnings(kind, data, item));
        const asked = requestedCount();
        const range = countRange(asked);
        if (count && range && (count < range[0] || count > range[1])) {
          warnings.push(`You asked for ${asked} ${KIND_NAMES[kind].item[1]} but the reply has ${count}.` + (kind === "cards" && count < range[0] ? " Cards with the same front are merged into one." : ""));
        }
      } catch (e) {
        errors.push(e.message);
      }
    }
  }

  if (item && !errors.length) {
    checked = { data, item };
    const names = KIND_NAMES[kind];
    const count = kind === "cards" ? item.cards.length : item.questions.length;
    const target = selectedTarget();
    $("preview-summary").textContent = target
      ? `Adding ${plural(count, names.item)} to "${target.item.title}". Any with the same ${kind === "cards" ? "front" : "prompt"} as an existing one replace it.`
      : `"${$("title").value.trim() || item.title}": ${plural(count, names.item)}`;
    renderPreview(item);
  }

  $("result").classList.remove("hidden");
  showList("errors", errors);
  showList("warnings", warnings);
  $("preview").classList.toggle("hidden", !checked);
  $("save-btn").classList.toggle("hidden", !checked);
  $("save-btn").textContent = selectedTarget() ? `Add to ${KIND_NAMES[kind].whole}` : `Save ${KIND_NAMES[kind].whole}`;
  $("copy-fix").classList.toggle("hidden", !(errors.length || warnings.length) || !json);
  $("fix-backslashes").classList.toggle("hidden", fixBackslashes(json) === json);
  lastProblems = [...errors, ...warnings];
}

$("check-btn").addEventListener("click", checkReply);
$("reply").addEventListener("paste", () => setTimeout(checkReply, 0));
$("reply").addEventListener("input", () => {
  checked = null;
  $("save-btn").classList.add("hidden");
});

$("fix-backslashes").addEventListener("click", () => {
  $("reply").value = fixBackslashes(extractJSON($("reply").value));
  checkReply();
});

$("copy-fix").addEventListener("click", (e) => {
  const text = [
    "Your JSON reply had these problems:",
    ...lastProblems.map((p) => `- ${p}`),
    "",
    "Reply again with the complete, corrected JSON object only, in the same format as before, with no other text and no code fences.",
  ].join("\n");
  copyText(text, e.currentTarget);
});

// ---- Saving ----

// Cards from `incoming` are added to `current`; ones with the same front replace the old back.
function mergeCards(current, incoming) {
  const cards = {};
  for (const c of normalizeCards(current.cards ?? {})) cards[c.front] = c.back;
  for (const c of normalizeCards(incoming.cards ?? {})) cards[c.front] = c.back;
  return { ...current, cards };
}

// Questions from `incoming` are added to `current`; ones with the same prompt replace the old one.
function mergeQuestions(current, incoming) {
  const questions = Array.isArray(current.questions) ? [...current.questions] : [];
  const promptOf = (q) => String(q?.prompt ?? "").trim();
  for (const q of incoming.questions) {
    const at = questions.findIndex((old) => promptOf(old) === promptOf(q));
    if (at === -1) questions.push(q);
    else questions[at] = q;
  }
  return { ...current, questions };
}

// Progress is keyed by card front or question prompt, so when editing changes them, move each
// mark to the new text. `origins` comes from collectManual(): [{ from, to, keys }] where `from`
// is the text before editing (undefined for new ones) and `keys` maps old option letters to new.
// Marks of removed cards and questions, and answers that picked a removed option, are dropped.
async function carryProgress(id, origins) {
  const old = (await Store.getProgress(kind))[id] ?? {};
  const next = {};
  for (const { from, to, keys } of origins) {
    if (from === undefined || !(from in old)) continue;
    let value = old[from];
    if (kind === "quizzes") {
      value = Array.isArray(value) ? value.map((k) => keys[k]) : [];
      if (!value.length || value.some((k) => !k)) continue;
    }
    next[to] = value;
  }
  const [group, itemField, valueField] = kind === "cards" ? ["deck", "card", "status"] : ["quiz", "question", "selected"];
  for (const key of new Set([...Object.keys(old), ...Object.keys(next)])) {
    if (JSON.stringify(old[key]) === JSON.stringify(next[key])) continue;
    await Store.updateProgress(kind, { [group]: id, [itemField]: key, [valueField]: next[key] ?? null });
  }
}

// Save `data` (a deck or quiz, maybe without a title) as a new one, into the chosen one, or
// over the one being edited, then open it. Problems are shown in the element `errorId`.
async function saveData(data, errorId, origins = null) {
  const target = selectedTarget();
  let id;
  let toSave;
  try {
    if (editing) {
      id = editing.id;
      const current = await Store.getItem(kind, id);
      if (!current) throw new Error(`"${editing.title}" no longer exists`);
      // Keep its date and any other keys, with "title" first in the file.
      const field = kind === "cards" ? "cards" : "questions";
      const { title: _t, [field]: _old, ...rest } = current;
      toSave = { title: $("title").value.trim(), ...rest, [field]: data[field] };
    } else if (target) {
      id = target.id;
      const current = await Store.getItem(kind, id);
      if (!current) throw new Error(`"${target.item.title}" no longer exists`);
      toSave = kind === "cards" ? mergeCards(current, data) : mergeQuestions(current, data);
      normalizeItem(kind, toSave, id);
    } else {
      const title = $("title").value.trim() || String(data.title || "").trim() || `Untitled ${KIND_NAMES[kind].whole}`;
      const all = await Store.listItems(kind);
      id = makeId(title, new Set(all.map((e) => e.id.toLowerCase())), KIND_NAMES[kind].whole);
      const { title: _t, date, ...rest } = data;
      toSave = { title, date: date || todayString(), ...rest };
    }
    await Store.saveItem(kind, id, toSave);
  } catch (e) {
    $(errorId).textContent = `Couldn't save: ${e.message}`;
    $(errorId).classList.remove("hidden");
    return;
  }
  if (editing && origins) {
    try {
      await carryProgress(id, origins);
    } catch {
      // The edit is saved; at worst some marks stay under the old text.
    }
  }
  manualDirty = false;
  location.href = (kind === "cards" ? "cards?deck=" : "quiz?quiz=") + encodeURIComponent(id);
}

$("save-btn").addEventListener("click", () => checked && saveData(checked.data, "save-error"));

// ---- Manual mode ----
// One editor box per card or question. Decks and quizzes have their own list, so switching
// the type keeps what was typed in the other. Nothing is read until Save.

let manualDirty = false; // typed something that isn't saved yet

const manualList = () => (kind === "cards" ? $("manual-cards") : $("manual-questions"));
const fieldOf = (el, name) => el.querySelector(`[data-field="${name}"]`);

function labeled(label, control, className = "field") {
  return h("label", { class: className }, h("span", { class: "field-label" }, label), control);
}

function itemHeader(item) {
  return h(
    "div",
    { class: "manual-item-header" },
    h("span", { "data-number": "" }),
    h("button", { type: "button", class: "link-danger font-normal", onclick: () => removeItem(item) }, "Remove")
  );
}

// `card` ({ front, back }) fills it in when editing; its front is kept to carry progress over.
function cardEditor(card) {
  const item = h("div", { class: "manual-item" });
  item.append(
    itemHeader(item),
    labeled("Front", h("textarea", { rows: 2, class: "input", "data-field": "front" })),
    labeled("Back", h("textarea", { rows: 2, class: "input", "data-field": "back" }))
  );
  if (card) {
    fieldOf(item, "front").value = card.front;
    fieldOf(item, "back").value = card.back;
    item.dataset.original = card.front;
  }
  return item;
}

// `option` ({ key, text, graph, correct }, with graph as typed text) fills it in when editing.
function optionRow(option) {
  const row = h("div", { class: "option-row" });
  const toggle = h("button", { type: "button", class: "correct-toggle", "aria-pressed": "false", title: "Mark as correct" });
  toggle.addEventListener("click", () => {
    toggle.setAttribute("aria-pressed", String(toggle.getAttribute("aria-pressed") !== "true"));
    manualDirty = true;
  });
  const remove = h("button", { type: "button", class: "icon-btn size-8 shrink-0 text-lg disabled:invisible", "aria-label": "Remove option", "data-remove": "" }, "×");
  remove.addEventListener("click", () => {
    const item = row.closest(".manual-item");
    row.remove();
    relabelOptions(item);
  });
  row.append(
    toggle,
    h("input", { type: "text", class: "input min-w-0 flex-1", "data-field": "option-text", placeholder: "Option" }),
    h("input", { type: "text", class: "input manual-graph w-28 shrink-0 sm:w-44", "data-field": "option-graph", placeholder: "Graph (optional)" }),
    remove
  );
  if (option) {
    fieldOf(row, "option-text").value = option.text;
    fieldOf(row, "option-graph").value = option.graph;
    toggle.setAttribute("aria-pressed", String(option.correct));
    row.dataset.key = option.key;
  }
  return row;
}

// Letter the options a, b, c, ... and allow 2 to 10 of them.
function relabelOptions(item) {
  const rows = [...item.querySelectorAll(".option-row")];
  rows.forEach((row, i) => {
    const toggle = row.querySelector(".correct-toggle");
    toggle.textContent = OPTION_KEYS[i];
    toggle.setAttribute("aria-label", `Option ${OPTION_KEYS[i]} is correct`);
    row.querySelector("[data-remove]").disabled = rows.length <= 2;
  });
  item.querySelector("[data-add-option]").classList.toggle("hidden", rows.length >= OPTION_KEYS.length);
}

// `question` ({ prompt, graph, options, explanation }, graphs as typed text) fills it in when editing.
function questionEditor(question) {
  const item = h("div", { class: "manual-item" });
  const options = h("div", { class: "flex flex-col gap-2" });
  const addOption = h("button", { type: "button", class: "btn btn-sm btn-muted self-start", "data-add-option": "" }, "+ Add option");
  addOption.addEventListener("click", () => {
    const row = optionRow();
    options.append(row);
    relabelOptions(item);
    updateGraphFields();
    row.querySelector("input").focus();
  });
  if (question) options.append(...question.options.map(optionRow));
  else for (let i = 0; i < 4; i++) options.append(optionRow());
  item.append(
    itemHeader(item),
    labeled("Question", h("textarea", { rows: 2, class: "input", "data-field": "prompt" })),
    labeled("Graph (optional)", h("input", { type: "text", class: "input", "data-field": "graph", placeholder: "e.g. x^2 or sin(x); cos(x)" }), "field manual-graph"),
    h(
      "div",
      { class: "field" },
      h("span", { class: "field-label" }, "Options ", h("span", { class: "muted font-normal" }, "(click a letter to mark it correct)")),
      options,
      addOption
    ),
    labeled("Explanation (optional)", h("textarea", { rows: 2, class: "input", "data-field": "explanation" }))
  );
  if (question) {
    fieldOf(item, "prompt").value = question.prompt;
    fieldOf(item, "graph").value = question.graph;
    fieldOf(item, "explanation").value = question.explanation;
    item.dataset.original = question.prompt;
  }
  relabelOptions(item);
  return item;
}

function addManualItem(focus = true) {
  const item = kind === "cards" ? cardEditor() : questionEditor();
  manualList().append(item);
  renumberItems();
  updateGraphFields();
  if (focus) item.querySelector("textarea").focus();
}

function removeItem(item) {
  item.remove();
  if (!manualList().children.length) addManualItem(false);
  renumberItems();
  manualDirty = true;
}

function renumberItems() {
  const noun = kind === "cards" ? "Card" : "Question";
  [...manualList().children].forEach((item, i) => (item.querySelector("[data-number]").textContent = `${noun} ${i + 1}`));
}

// Graph fields are only shown while "Include graphs of functions" is ticked.
function updateGraphFields() {
  const show = $("graphs").checked;
  $$(".manual-graph").forEach((el) => el.classList.toggle("hidden", !show));
}

function updateManual() {
  const names = KIND_NAMES[kind];
  $("manual-cards").classList.toggle("hidden", kind !== "cards");
  $("manual-questions").classList.toggle("hidden", kind !== "quizzes");
  $("manual-title").textContent = `${editing ? "Edit" : "Add"} ${names.item[1]}`;
  $("manual-add").textContent = `+ Add ${names.item[0]}`;
  $("manual-save").textContent = editing ? "Save changes" : selectedTarget() ? `Add to ${names.whole}` : `Save ${names.whole}`;
  $("manual-hint").textContent =
    "Text can use LaTeX: $...$ for inline math and $$...$$ for display math." +
    (kind === "quizzes" ? " Mark more than one option correct to make a \u201cselect all that apply\u201d question." : "") +
    (kind === "quizzes" && $("graphs").checked ? ' A graph is a function of x like x^2 or sin(x)/x, several separated by ; like sin(x); cos(x), or a graph object like {"functions": ["x^2"], "x": [-5, 5]}.' : "");
  if (!manualList().children.length) addManualItem(false);
}

// "x^2" stays a string, "sin(x); cos(x)" becomes a list, and anything starting with { or [ is read as JSON.
function parseGraphInput(text) {
  if (/^[[{]/.test(text)) {
    try {
      return JSON.parse(text);
    } catch {
      throw new Error(`the graph ${quote(text)} isn't valid JSON`);
    }
  }
  const functions = text.split(";").map((f) => f.trim()).filter(Boolean);
  return functions.length === 1 ? functions[0] : functions;
}

// The reverse of parseGraphInput, for filling in the editors: a graph as it's typed.
function graphText(graph) {
  if (typeof graph === "string") return graph;
  if (Array.isArray(graph) && graph.length && graph.every((f) => typeof f === "string")) return graph.join("; ");
  return JSON.stringify(graph);
}

// Read the editors into a deck or quiz. Returns { data, errors, origins }; blank cards and
// questions are skipped. `origins` says where each saved one came from (see carryProgress).
function collectManual() {
  const errors = [];
  const items = [...manualList().children];
  const data = {};
  const origins = [];

  if (kind === "cards") {
    const cards = new Map();
    items.forEach((item, i) => {
      const front = fieldOf(item, "front").value.trim();
      const back = fieldOf(item, "back").value.trim();
      if (!front && !back) return;
      if (!front) errors.push(`Card ${i + 1}: fill in the front.`);
      else if (!back) errors.push(`Card ${i + 1}: fill in the back.`);
      else if (cards.has(front)) errors.push(`Card ${i + 1}: another card already has this front.`);
      else {
        cards.set(front, back);
        origins.push({ from: item.dataset.original, to: front });
      }
    });
    data.cards = Object.fromEntries(cards);
    if (!cards.size && !errors.length) errors.push("Add at least one card.");
  } else {
    const showGraphs = $("graphs").checked;
    const prompts = new Set();
    data.questions = [];
    items.forEach((item, i) => {
      const prompt = fieldOf(item, "prompt").value.trim();
      const graph = showGraphs ? fieldOf(item, "graph").value.trim() : "";
      const explanation = fieldOf(item, "explanation").value.trim();
      const options = [...item.querySelectorAll(".option-row")].map((row) => ({
        text: fieldOf(row, "option-text").value.trim(),
        graph: showGraphs ? fieldOf(row, "option-graph").value.trim() : "",
        correct: row.querySelector(".correct-toggle").getAttribute("aria-pressed") === "true",
        key: row.dataset.key,
      }));
      const filled = options.filter((o) => o.text || o.graph);
      if (!prompt && !graph && !explanation && !filled.length) return;
      try {
        if (!prompt) throw new Error("write the question.");
        if (prompts.has(prompt)) throw new Error("another question already asks this.");
        if (filled.length < 2) throw new Error("fill in at least two options.");
        if (!filled.some((o) => o.correct)) throw new Error("mark the correct answer by clicking its letter.");
        const raw = { prompt };
        if (graph) raw.graph = parseGraphInput(graph);
        filled.forEach((o, j) => (raw[OPTION_KEYS[j]] = o.graph ? { ...(o.text && { text: o.text }), graph: parseGraphInput(o.graph) } : o.text));
        raw.correct = filled.flatMap((o, j) => (o.correct ? [OPTION_KEYS[j]] : []));
        if (explanation) raw.explanation = explanation;
        normalizeQuestion(raw);
        prompts.add(prompt);
        data.questions.push(raw);
        const keys = Object.fromEntries(filled.flatMap((o, j) => (o.key ? [[o.key, OPTION_KEYS[j]]] : [])));
        origins.push({ from: item.dataset.original, to: prompt, keys });
      } catch (e) {
        errors.push(`Question ${i + 1}: ${e.message}`);
      }
    });
    if (!data.questions.length && !errors.length) errors.push("Add at least one question.");
  }

  if (!selectedTarget() && !$("title").value.trim()) errors.unshift(`Give the ${KIND_NAMES[kind].whole} a title in step 1.`);
  return { data, errors, origins };
}

$("manual-add").addEventListener("click", () => addManualItem());
$("graphs").addEventListener("change", () => {
  updateGraphFields();
  updateManual();
});
$("manual-steps").addEventListener("input", () => (manualDirty = true));
$("manual-save").addEventListener("click", () => {
  const { data, errors, origins } = collectManual();
  showList("manual-errors", errors);
  $("manual-save-error").classList.add("hidden");
  if (!errors.length) saveData(data, "manual-save-error", origins);
});
window.addEventListener("beforeunload", (e) => {
  if (manualDirty) e.preventDefault();
});

// ---- Start ----

async function loadExisting() {
  for (const k of ["cards", "quizzes"]) {
    try {
      const list = await Store.listItems(k);
      existing[k] = list
        .filter((e) => !e.error)
        .flatMap((e) => {
          try {
            return [{ id: e.id, item: normalizeItem(k, e.data, e.id) }];
          } catch {
            return [];
          }
        })
        .sort((a, b) => a.item.title.localeCompare(b.item.title, undefined, { numeric: true }));
    } catch {
      existing[k] = [];
    }
  }
}

// Fill the manual editors with the deck or quiz being edited. Graphs are shown as they're
// written in the file, so the raw questions are read alongside the normalized ones.
async function loadForEditing() {
  const raw = await Store.getItem(kind, editing.id);
  if (!raw) throw new Error("it doesn't exist. It may have been deleted.");
  const item = normalizeItem(kind, raw, editing.id);
  editing.title = item.title;
  $("title").value = item.title;
  document.title = `Edit ${item.title} · autoCards`;

  let editors;
  if (kind === "cards") {
    editors = item.cards.map(cardEditor);
  } else {
    const questions = item.questions.map((q, i) => {
      const rawQ = raw.questions[i];
      return {
        prompt: q.prompt,
        graph: q.graph ? graphText(rawQ.graph) : "",
        explanation: q.explanation,
        options: q.options.map((o) => ({ key: o.key, text: o.text, graph: o.graph ? graphText(rawQ[o.key].graph) : "", correct: q.correct.includes(o.key) })),
      };
    });
    if (item.questions.some((q) => q.graph || q.options.some((o) => o.graph))) $("graphs").checked = true;
    editors = questions.map(questionEditor);
  }
  manualList().replaceChildren(...editors);
  renumberItems();
  updateGraphFields();
  updateManual();
}

const params = new URLSearchParams(location.search);
setKind(params.get("type") === "quiz" ? "quizzes" : "cards");
if (params.get("edit")) {
  // Editing uses the manual editors only, and always saves over the same deck or quiz.
  editing = { id: params.get("edit"), title: params.get("edit") };
  $("mode-group").classList.add("hidden");
  $("kind-group").classList.add("hidden");
  $("page-title").textContent = `Edit ${KIND_NAMES[kind].whole}`;
  document.title = `Edit ${KIND_NAMES[kind].whole} · autoCards`;
  setMode("manual");
  loadForEditing().catch((e) => {
    $("request-form").classList.add("hidden");
    $("manual-steps").replaceChildren(h("p", { class: "save-error" }, `Couldn't open this ${KIND_NAMES[kind].whole} for editing: ${e.message}`));
  });
} else {
  setMode(params.get("mode") === "manual" ? "manual" : "ai");
  loadExisting().then(() => {
    renderTargets();
    updatePrompt();
  });
}
