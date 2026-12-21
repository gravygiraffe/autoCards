// Checks the JSON of a flashcard deck or quiz and fills in its defaults. These are the only
// checks in either mode: files in cards/ and questions/ are sent to the page as they are, and
// decks or quizzes that fail here are listed under "Problems" on the home page.
//
// normalizeDeck(data, id)  -> { id, title, date, cards: [{ front, back }] }
// normalizeQuiz(data, id)  -> { id, title, date, questions: [{ prompt, graph, options, correct, explanation }] }
// Both throw an Error saying what's wrong.

const OPTION_KEYS = "abcdefghij";
const CARD_STATUSES = ["got", "learning"];
const DEFAULT_GRAPH_X = [-10, 10];
const GRAPH_KEYS = ["functions", "x", "y", "pi_ticks"];
const GRAPH_FUNCTION_KEYS = ["fn", "label", "domain"];

const isPlainObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
const isNumber = (value) => typeof value === "number" && Number.isFinite(value);
const quote = (text) => JSON.stringify(text);

function unknownKeys(raw, allowed) {
  return Object.keys(raw).filter((k) => !allowed.includes(k)).sort();
}

// ---- Decks ----

// Accept either {"front": "back", ...} or [{"front": ..., "back": ...}, ...].
function normalizeCards(raw) {
  if (Array.isArray(raw)) {
    return raw.filter(isPlainObject).map((card) => ({ front: String(card.front ?? ""), back: String(card.back ?? "") }));
  }
  if (isPlainObject(raw)) {
    return Object.entries(raw).map(([front, back]) => ({ front, back: String(back) }));
  }
  throw new Error("'cards' must be an object or a list");
}

// Title, date and id shared by decks and quizzes.
function normalizeHeader(data, id) {
  if (!isPlainObject(data)) throw new Error("the file must contain a JSON object");
  return { id, title: String(data.title || id), date: String(data.date ?? "") };
}

function normalizeDeck(data, id) {
  const header = normalizeHeader(data, id);
  return { ...header, cards: normalizeCards(data.cards ?? {}) };
}

// ---- Quizzes ----

// Check a [low, high] range, like [-10, 10].
function numberPair(value, where) {
  const ok = Array.isArray(value) && value.length === 2 && isNumber(value[0]) && isNumber(value[1]) && value[0] < value[1];
  if (!ok) throw new Error(`${where} must be [low, high], two numbers with low < high`);
  return [value[0], value[1]];
}

// One function of a graph: "x^2" or {"fn": "x^2", "label": "f(x)", "domain": [0, 5]}.
// Comes out as { fn, label, domain }, with label "" and domain null when they're missing.
function normalizeGraphFunction(raw, where) {
  if (typeof raw === "string") raw = { fn: raw };
  if (!isPlainObject(raw)) throw new Error(`${where} has a function that isn't a string or an object`);

  const unknown = unknownKeys(raw, GRAPH_FUNCTION_KEYS);
  if (unknown.length) throw new Error(`${where} has a function with unknown keys ${quote(unknown)}`);

  const fn = raw.fn;
  if (typeof fn !== "string" || !fn.trim()) throw new Error(`${where} has a function without an 'fn' expression`);

  const label = raw.label ?? "";
  if (typeof label !== "string") throw new Error(`${where} has a function 'label' that isn't a string`);

  const domain = raw.domain == null ? null : numberPair(raw.domain, `${where} 'domain'`);
  return { fn: fn.trim(), label: label.trim(), domain };
}

// The "graph" of a question or option, written as "x^2", ["x^2", "sin(x)"] or
// {"functions": ..., "x": [-5, 5], "y": [-2, 2], "pi_ticks": true}. Comes out as
// { functions: [...], x: [low, high], y: [low, high] or null, pi_ticks }. Only the structure
// is checked here; graph.js parses the expressions and shows any mistakes in red.
function normalizeGraph(raw, where) {
  if (typeof raw === "string" || Array.isArray(raw)) raw = { functions: raw };
  if (!isPlainObject(raw)) throw new Error(`${where} has a 'graph' that isn't a string, list or object`);

  const unknown = unknownKeys(raw, GRAPH_KEYS);
  if (unknown.length) throw new Error(`${where} has a 'graph' with unknown keys ${quote(unknown)}`);

  let functions = raw.functions;
  if (typeof functions === "string" || isPlainObject(functions)) functions = [functions];
  if (!Array.isArray(functions) || !functions.length) throw new Error(`${where} has a 'graph' without any functions`);
  functions = functions.map((f) => normalizeGraphFunction(f, where));

  const x = "x" in raw ? numberPair(raw.x, `${where} graph 'x'`) : [...DEFAULT_GRAPH_X];
  const y = "y" in raw ? numberPair(raw.y, `${where} graph 'y'`) : null;

  const piTicks = raw.pi_ticks ?? false;
  if (typeof piTicks !== "boolean") throw new Error(`${where} has a 'pi_ticks' that isn't true or false`);

  return { functions, x, y, pi_ticks: piTicks };
}

// One answer option: "Paris" or {"text": "This one", "graph": "x^2"}.
// Comes out as { key, text, graph }, with graph null when there isn't one.
function normalizeOption(key, raw, prompt) {
  if (!isPlainObject(raw)) return { key, text: String(raw), graph: null };

  const where = `question ${quote(prompt)} option ${quote(key)}`;
  const unknown = unknownKeys(raw, ["text", "graph"]);
  if (unknown.length) throw new Error(`${where} has unknown keys ${quote(unknown)}`);

  const text = raw.text ?? "";
  if (typeof text !== "string") throw new Error(`${where} has a 'text' that isn't a string`);

  const graph = "graph" in raw ? normalizeGraph(raw.graph, where) : null;
  if (!text.trim() && !graph) throw new Error(`${where} needs a 'text' or a 'graph'`);
  return { key, text, graph };
}

// {"prompt": ..., "graph": ..., "a": ..., "b": ..., "correct": ["a"], "explanation": ...}
// comes out as { prompt, graph, options: [{ key, text, graph }], correct: ["a", ...], explanation }.
function normalizeQuestion(raw) {
  if (!isPlainObject(raw)) throw new Error("each question must be an object");

  const prompt = String(raw.prompt ?? "").trim();
  if (!prompt) throw new Error("every question needs a 'prompt'");

  const graph = "graph" in raw ? normalizeGraph(raw.graph, `question ${quote(prompt)}`) : null;

  const options = [...OPTION_KEYS].filter((key) => key in raw).map((key) => normalizeOption(key, raw[key], prompt));
  if (options.length < 2) throw new Error(`question ${quote(prompt)} needs at least two options`);

  let correct = raw.correct ?? [];
  if (typeof correct === "string") correct = [correct];
  if (!Array.isArray(correct)) correct = [];
  correct = correct.map((c) => String(c).toLowerCase());
  const keys = new Set(options.map((o) => o.key));
  if (!correct.length || !correct.every((c) => keys.has(c))) {
    throw new Error(`question ${quote(prompt)} has a missing or invalid 'correct' list`);
  }

  const explanation = raw.explanation ?? "";
  if (typeof explanation !== "string") throw new Error(`question ${quote(prompt)} has an 'explanation' that isn't a string`);

  return { prompt, graph, options, correct: [...new Set(correct)].sort(), explanation: explanation.trim() };
}

function normalizeQuiz(data, id) {
  const header = normalizeHeader(data, id);
  const questions = data.questions ?? [];
  if (!Array.isArray(questions)) throw new Error("'questions' must be a list");
  return { ...header, questions: questions.map(normalizeQuestion) };
}

// kind is "cards" (decks) or "quizzes", the same as everywhere else in the store.
const normalizeItem = (kind, data, id) => (kind === "cards" ? normalizeDeck(data, id) : normalizeQuiz(data, id));

// ---- Warnings ----
// Things that load fine but are probably mistakes, as a list of messages.

// Card fronts and quiz prompts identify progress, so repeats share (and overwrite) a mark.
function duplicateWarnings(kind, item) {
  const texts = kind === "cards" ? item.cards.map((c) => c.front) : item.questions.map((q) => q.prompt);
  const seen = new Set();
  const repeated = new Set();
  for (const text of texts) {
    if (seen.has(text)) repeated.add(text);
    seen.add(text);
  }
  const what = kind === "cards" ? "card front" : "question prompt";
  return [...repeated].map((text) => `The ${what} ${quote(text)} is used more than once`);
}

// A single backslash before f, b, t or r in JSON turns "\frac" into a form feed and "rac",
// "\theta" into a tab and "heta", and so on.
const CONTROL_CHARS = /[\b\f\t\r\v]/;

function controlCharWarnings(data) {
  let found = false;
  const visit = (value) => {
    if (found) return;
    if (typeof value === "string") found = CONTROL_CHARS.test(value);
    else if (value && typeof value === "object") Object.entries(value).forEach(([k, v]) => (visit(k), visit(v)));
  };
  visit(data);
  if (!found) return [];
  return ["Some text contains tab or form feed characters, which usually means a LaTeX backslash wasn't doubled (\\frac became a form feed and \"rac\")"];
}

function itemWarnings(kind, data, item) {
  return [...duplicateWarnings(kind, item), ...controlCharWarnings(data)];
}

// ---- Ids ----
// An id is the deck or quiz's file name without .json in Folder mode, so it's limited to
// characters that are safe in file names. Kept in sync with ID_PATTERN in app.py.
const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9 _.-]{0,99}$/;
const isValidId = (id) => typeof id === "string" && ID_PATTERN.test(id) && id.toLowerCase() !== "progress";

// A new id made from a title, like "chapter_3_review", that isn't in `taken`.
function makeId(title, taken, fallback) {
  const base = String(title).toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 60) || fallback;
  let id = base === "progress" ? `${base}_1` : base;
  for (let n = 2; taken.has(id); n++) id = `${base}_${n}`;
  return id;
}

// ---- Dates ----
// Dates are written "MM/DD/YYYY". Returns a Date, or null if missing or invalid.
function parseDate(text) {
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(String(text ?? "").trim());
  if (!m) return null;
  const [month, day, year] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const date = new Date(year, month - 1, day);
  if (date.getMonth() !== month - 1 || date.getDate() !== day) return null;
  return date;
}

function todayString() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  return `${pad(d.getMonth() + 1)}/${pad(d.getDate())}/${d.getFullYear()}`;
}
