// Builder page: turns a short description into a prompt for an AI chat, then checks the
// JSON reply and saves it as a new deck or quiz, or adds it to an existing one.
//
// The rules in the prompts match ADDING_CARDS.md and ADDING_QUESTIONS.md (the versions for
// agents that write the files directly). Change both together.

const KIND_NAMES = {
  cards: { item: ["card", "cards"], whole: "deck", label: "Number of cards", newLabel: "New deck" },
  quizzes: { item: ["question", "questions"], whole: "quiz", label: "Number of questions", newLabel: "New quiz" },
};

let kind = "cards";
let existing = { cards: [], quizzes: [] }; // [{ id, title, data }] that load without errors
let checked = null;                         // the last reply that passed the check: { data, item }
let lastProblems = [];                      // its errors and warnings, for the fix-up prompt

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

function buildCardsPrompt(n, description, target) {
  return [
    `Make a deck of ${n} flashcards about the following:`,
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
    `- Make exactly ${n} cards.`,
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
  const optionCount = Number($("option-count").value);
  const keys = [...OPTION_KEYS.slice(0, optionCount)];
  const multi = $("multi").checked;
  const example = (correct, why) => [
    "        {",
    '            "prompt": "Question text",',
    ...keys.map((k) => `            "${k}": "option",`),
    `            "correct": [${correct.map((k) => `"${k}"`).join(", ")}],`,
    `            "explanation": "${why}"`,
    "        }",
  ];
  return [
    `Make a multiple choice quiz of ${n} questions about the following:`,
    "",
    description || "(describe the topic here)",
    "",
    REPLY_RULE,
    "{",
    '    "title": "Quiz title",',
    '    "questions": [',
    ...example(["b"], "Why b is correct").map((line) => (line === "        }" ? "        }," : line)),
    ...(multi ? example(["a", "c"], "Why a and c are correct") : example(["d"], "Why d is correct")),
    "    ]",
    "}",
    "",
    "Rules:",
    `- Make exactly ${n} questions.`,
    `- Give each question ${optionCount} options, using the lowercase keys ${keys.join(", ")}.`,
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

function requestedCount() {
  const n = Math.round(Number($("count").value));
  return n > 0 ? n : 20;
}

function updatePrompt() {
  const description = $("description").value.trim();
  const target = selectedTarget();
  const n = requestedCount();
  $("prompt").value = kind === "cards" ? buildCardsPrompt(n, description, target) : buildQuizPrompt(n, description, target);
}

// ---- Form ----

function selectedTarget() {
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
  highlightFilter(kind);
  $("count-label").textContent = KIND_NAMES[kind].label;
  $("quiz-options").classList.toggle("hidden", kind !== "quizzes");
  $("reply").placeholder = kind === "cards" ? '{"title": ..., "cards": {...}}' : '{"title": ..., "questions": [...]}';
  renderTargets();
  onTargetChange();
  if ($("reply").value.trim()) checkReply();
}

function onTargetChange() {
  $("title-field").classList.toggle("hidden", Boolean(selectedTarget()));
  updatePrompt();
}

$$(".filter-btn").forEach((btn) => btn.addEventListener("click", () => setKind(btn.dataset.filter)));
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
        if (count && count !== asked) {
          warnings.push(`You asked for ${asked} ${KIND_NAMES[kind].item[1]} but the reply has ${count}.` + (kind === "cards" && count < asked ? " Cards with the same front are merged into one." : ""));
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

async function save() {
  if (!checked) return;
  const { data } = checked;
  const target = selectedTarget();
  let id;
  let toSave;
  try {
    if (target) {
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
    $("save-error").textContent = `Couldn't save: ${e.message}`;
    $("save-error").classList.remove("hidden");
    return;
  }
  location.href = (kind === "cards" ? "cards.html?deck=" : "quiz.html?quiz=") + encodeURIComponent(id);
}

$("save-btn").addEventListener("click", save);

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

const startKind = new URLSearchParams(location.search).get("type") === "quiz" ? "quizzes" : "cards";
setKind(startKind);
loadExisting().then(() => {
  renderTargets();
  updatePrompt();
});
