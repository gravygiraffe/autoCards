// Where decks, quizzes and progress live. window.AC_BACKEND (set by config.js) picks one of:
//   LocalStore   this browser's localStorage, for GitHub Pages or any static file server
//   ServerStore  the cards/ and questions/ folders, through the API in app.py
// Both have the same async functions, so the pages don't care which one is active.
// `kind` is always "cards" or "quizzes".
//
//   listItems(kind)              -> [{ id, data } | { id, error }]  (data is the deck's raw JSON)
//   getItem(kind, id)            -> data, or null if there's no such deck or quiz
//   saveItem(kind, id, data)     /  deleteItem(kind, id)
//   getProgress(kind)            -> cards: { deckId: { front: "got" | "learning" } }
//                                   quizzes: { quizId: { prompt: ["a", "c"] } }
//   updateProgress(kind, update) -> applies one change (see applyUpdate)
//   markOpened(kind, id)         /  getLastOpened() -> { cards: { id: seconds }, quizzes: {...} }
//   exportAll()                  -> the master export object (see checkExport)
//   importAll(data, mode)        -> mode "merge" or "replace"
//   onChange(callback)           -> calls back when another tab changes the data (Website mode only)
//
// Theme, "Track learning" and collapsed months always stay in localStorage, in both modes.

const EXPORT_VERSION = 1;
const SETTING_KEYS = ["theme", "trackLearning"];
const COLLAPSED_PREFIX = "collapsed-";
const LAST_EXPORTED_KEY = "ac.lastExported";

// ---- Progress updates ----
// Pages send one change at a time, never all of their progress, so two open tabs (or two
// devices in Flask mode) don't overwrite each other's marks. Same rules as apply_update in app.py.
//   cards:   { deck, card, status: "got" | "learning" | null }   or  { deck, reset: true }
//   quizzes: { quiz, question, selected: ["a", "c"] | null }      or  { quiz, reset: true }
const PROGRESS_FIELDS = {
  cards: { group: "deck", item: "card", value: "status", validate: cardStatus },
  quizzes: { group: "quiz", item: "question", value: "selected", validate: quizSelection },
};

function cardStatus(value) {
  if (!CARD_STATUSES.includes(value)) throw new Error(`'status' must be one of ${quote(CARD_STATUSES)} or null`);
  return value;
}

function quizSelection(value) {
  const ok = Array.isArray(value) && value.length && value.every((k) => typeof k === "string" && k.length === 1 && OPTION_KEYS.includes(k));
  if (!ok) throw new Error(`'selected' must be a non-empty list of option keys (${[...OPTION_KEYS].join(", ")}) or null`);
  return [...new Set(value)].sort();
}

// Apply one change to the progress data, in place.
function applyUpdate(kind, data, update) {
  const f = PROGRESS_FIELDS[kind];
  const group = update[f.group];
  if (typeof group !== "string") throw new Error(`'${f.group}' must be a string`);
  if (update.reset === true) {
    delete data[group];
    return;
  }
  const item = update[f.item];
  if (typeof item !== "string") throw new Error(`'${f.item}' must be a string`);
  const value = update[f.value] == null ? null : f.validate(update[f.value]);

  if (!isPlainObject(data[group])) data[group] = {};
  if (value) data[group][item] = value;
  else delete data[group][item];
  if (!Object.keys(data[group]).length) delete data[group];
}

// ---- Export files ----
// {
//   "app": "autoCards", "version": 1, "exportedAt": "2026-12-20T...",
//   "decks":    { id: deck JSON, ... },
//   "quizzes":  { id: quiz JSON, ... },
//   "progress": { "cards": {...}, "quizzes": {...} },
//   "lastOpened": { "cards": { id: seconds }, "quizzes": {...} },
//   "settings": { "theme": "dark", "trackLearning": "on", "collapsed": { section: "1" } }
// }
// The items keys are "decks" and "quizzes" in the file, but "cards" and "quizzes" in the store.
const EXPORT_ITEMS = { cards: "decks", quizzes: "quizzes" };

// Check a parsed export file before anything is written. Returns { data, problems }, where
// data has every section filled in and problems is a list of messages (empty if it's fine).
function checkExport(raw) {
  const problems = [];
  if (!isPlainObject(raw) || raw.app !== "autoCards") {
    return { data: null, problems: ["This isn't an autoCards export file (it should have \"app\": \"autoCards\")"] };
  }
  if (!Number.isInteger(raw.version) || raw.version > EXPORT_VERSION) {
    problems.push(`Unsupported export version ${quote(raw.version)}. Update autoCards and try again`);
  }

  const section = (value, name) => {
    if (value === undefined) return {};
    if (!isPlainObject(value)) problems.push(`"${name}" must be an object`);
    return isPlainObject(value) ? value : {};
  };

  const data = { app: "autoCards", version: EXPORT_VERSION, exportedAt: raw.exportedAt ?? null };
  for (const [kind, key] of Object.entries(EXPORT_ITEMS)) {
    data[key] = section(raw[key], key);
    for (const [id, item] of Object.entries(data[key])) {
      if (!isValidId(id)) problems.push(`${key}: ${quote(id)} isn't a valid id`);
      try {
        normalizeItem(kind, item, id);
      } catch (e) {
        problems.push(`${key}: ${id}: ${e.message}`);
      }
    }
  }

  const progress = section(raw.progress, "progress");
  data.progress = { cards: section(progress.cards, "progress.cards"), quizzes: section(progress.quizzes, "progress.quizzes") };
  for (const kind of ["cards", "quizzes"]) {
    for (const [group, entries] of Object.entries(data.progress[kind])) {
      if (!isPlainObject(entries)) {
        problems.push(`progress.${kind}: ${quote(group)} must be an object`);
        continue;
      }
      for (const value of Object.values(entries)) {
        try {
          PROGRESS_FIELDS[kind].validate(value);
        } catch (e) {
          problems.push(`progress.${kind}: ${group}: ${e.message}`);
          break;
        }
      }
    }
  }

  const opened = section(raw.lastOpened, "lastOpened");
  data.lastOpened = { cards: section(opened.cards, "lastOpened.cards"), quizzes: section(opened.quizzes, "lastOpened.quizzes") };
  data.settings = section(raw.settings, "settings");
  return { data, problems };
}

// Merge one progress section into another: entries in `incoming` win.
function mergeProgress(target, incoming) {
  for (const [group, entries] of Object.entries(incoming)) {
    target[group] = { ...(isPlainObject(target[group]) ? target[group] : {}), ...entries };
  }
  return target;
}

// Keep the most recent time for each item.
function mergeOpened(target, incoming) {
  for (const [id, when] of Object.entries(incoming)) {
    if (isNumber(when) && !(target[id] >= when)) target[id] = when;
  }
  return target;
}

// ---- Settings (always in localStorage) ----
function readSettings() {
  const settings = { collapsed: {} };
  for (const key of SETTING_KEYS) {
    const value = localStorage.getItem(key);
    if (value !== null) settings[key] = value;
  }
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (key.startsWith(COLLAPSED_PREFIX)) settings.collapsed[key.slice(COLLAPSED_PREFIX.length)] = localStorage.getItem(key);
  }
  return settings;
}

function writeSettings(settings, mode) {
  if (mode === "replace") {
    const old = [];
    for (let i = 0; i < localStorage.length; i++) {
      if (localStorage.key(i).startsWith(COLLAPSED_PREFIX)) old.push(localStorage.key(i));
    }
    old.forEach((key) => localStorage.removeItem(key));
  }
  for (const key of SETTING_KEYS) {
    if (typeof settings[key] === "string") localStorage.setItem(key, settings[key]);
  }
  for (const [section, value] of Object.entries(isPlainObject(settings.collapsed) ? settings.collapsed : {})) {
    if (value === "0" || value === "1") localStorage.setItem(COLLAPSED_PREFIX + section, value);
  }
}

// ---- LocalStore ----
const LOCAL_KEYS = {
  items: { cards: "ac.decks", quizzes: "ac.quizzes" },
  progress: { cards: "ac.cardProgress", quizzes: "ac.quizProgress" },
  lastOpened: "ac.lastOpened",
};

function readLocal(key) {
  try {
    const value = JSON.parse(localStorage.getItem(key));
    return isPlainObject(value) ? value : {};
  } catch {
    return {};
  }
}

// Throws if the browser's storage is full (about 5 MB per site) or disabled.
function writeLocal(key, value) {
  localStorage.setItem(key, JSON.stringify(value));
}

function readOpened() {
  const data = readLocal(LOCAL_KEYS.lastOpened);
  return { cards: isPlainObject(data.cards) ? data.cards : {}, quizzes: isPlainObject(data.quizzes) ? data.quizzes : {} };
}

const LocalStore = {
  mode: "local",

  async listItems(kind) {
    return Object.entries(readLocal(LOCAL_KEYS.items[kind])).map(([id, data]) => ({ id, data }));
  },
  async getItem(kind, id) {
    return readLocal(LOCAL_KEYS.items[kind])[id] ?? null;
  },
  async saveItem(kind, id, data) {
    if (!isValidId(id)) throw new Error(`${quote(id)} isn't a valid id`);
    // Re-read right before writing so a save in another tab isn't lost.
    const items = readLocal(LOCAL_KEYS.items[kind]);
    items[id] = data;
    writeLocal(LOCAL_KEYS.items[kind], items);
  },
  async deleteItem(kind, id) {
    const items = readLocal(LOCAL_KEYS.items[kind]);
    delete items[id];
    writeLocal(LOCAL_KEYS.items[kind], items);
  },

  async getProgress(kind) {
    return readLocal(LOCAL_KEYS.progress[kind]);
  },
  async updateProgress(kind, update) {
    const data = readLocal(LOCAL_KEYS.progress[kind]);
    applyUpdate(kind, data, update);
    writeLocal(LOCAL_KEYS.progress[kind], data);
    return data;
  },

  async markOpened(kind, id) {
    const data = readOpened();
    data[kind][id] = Date.now() / 1000;
    writeLocal(LOCAL_KEYS.lastOpened, data);
  },
  async getLastOpened() {
    return readOpened();
  },

  async exportAll() {
    return {
      app: "autoCards",
      version: EXPORT_VERSION,
      exportedAt: new Date().toISOString(),
      decks: readLocal(LOCAL_KEYS.items.cards),
      quizzes: readLocal(LOCAL_KEYS.items.quizzes),
      progress: { cards: readLocal(LOCAL_KEYS.progress.cards), quizzes: readLocal(LOCAL_KEYS.progress.quizzes) },
      lastOpened: readOpened(),
      settings: readSettings(),
    };
  },
  // `data` must already have passed checkExport.
  async importAll(data, mode) {
    const replace = mode === "replace";
    const next = {};
    for (const [kind, key] of Object.entries(EXPORT_ITEMS)) {
      next[LOCAL_KEYS.items[kind]] = replace ? data[key] : { ...readLocal(LOCAL_KEYS.items[kind]), ...data[key] };
      next[LOCAL_KEYS.progress[kind]] = replace ? data.progress[kind] : mergeProgress(readLocal(LOCAL_KEYS.progress[kind]), data.progress[kind]);
    }
    const opened = replace ? { cards: {}, quizzes: {} } : readOpened();
    next[LOCAL_KEYS.lastOpened] = { cards: mergeOpened(opened.cards, data.lastOpened.cards), quizzes: mergeOpened(opened.quizzes, data.lastOpened.quizzes) };

    // Write everything only after it's all been built, and put the old values back if the
    // browser runs out of space partway through.
    const previous = Object.fromEntries(Object.keys(next).map((key) => [key, localStorage.getItem(key)]));
    try {
      for (const [key, value] of Object.entries(next)) writeLocal(key, value);
    } catch (e) {
      for (const [key, value] of Object.entries(previous)) {
        if (value === null) localStorage.removeItem(key);
        else localStorage.setItem(key, value);
      }
      throw e;
    }
    writeSettings(data.settings, mode);
  },

  onChange(callback) {
    const keys = new Set([...Object.values(LOCAL_KEYS.items), ...Object.values(LOCAL_KEYS.progress), LOCAL_KEYS.lastOpened]);
    window.addEventListener("storage", (e) => {
      if (e.key === null || keys.has(e.key)) callback();
    });
  },
};

// ---- ServerStore ----
// See the API routes in app.py. Paths are relative so they work wherever the site is served.
const SERVER_PATHS = {
  items: { cards: "api/decks", quizzes: "api/quizzes" },
  progress: { cards: "api/progress", quizzes: "api/quiz-progress" },
};

async function request(url, { method = "GET", body } = {}) {
  const options = { method, cache: "no-store" };
  if (body !== undefined) {
    options.headers = { "Content-Type": "application/json" };
    options.body = JSON.stringify(body);
  }
  const res = await fetch(url, options);
  if (!res.ok) {
    // Flask's error pages are HTML; pull the message out of <p> if there is one.
    const text = await res.text();
    const message = new DOMParser().parseFromString(text, "text/html").querySelector("p")?.textContent || res.statusText;
    const error = new Error(message);
    error.status = res.status;
    throw error;
  }
  return res.status === 204 ? null : res.json();
}

const itemUrl = (kind, id) => `${SERVER_PATHS.items[kind]}/${encodeURIComponent(id)}`;

const ServerStore = {
  mode: "server",

  async listItems(kind) {
    return request(SERVER_PATHS.items[kind]);
  },
  async getItem(kind, id) {
    try {
      return await request(itemUrl(kind, id));
    } catch (e) {
      if (e.status === 404) return null;
      throw e;
    }
  },
  async saveItem(kind, id, data) {
    await request(itemUrl(kind, id), { method: "PUT", body: data });
  },
  async deleteItem(kind, id) {
    await request(itemUrl(kind, id), { method: "DELETE" });
  },

  async getProgress(kind) {
    return request(SERVER_PATHS.progress[kind]);
  },
  async updateProgress(kind, update) {
    return request(SERVER_PATHS.progress[kind], { method: "POST", body: update });
  },

  async markOpened(kind, id) {
    await request("api/opened", { method: "POST", body: { kind, id } });
  },
  async getLastOpened() {
    return request("api/opened");
  },

  async exportAll() {
    return { ...(await request("api/export")), settings: readSettings() };
  },
  async importAll(data, mode) {
    const { settings, ...rest } = data;
    await request(`api/import?mode=${encodeURIComponent(mode)}`, { method: "POST", body: rest });
    writeSettings(settings, mode);
  },

  onChange() {},
};

// Read the config to determine which store function to use
// It odes this by setting the Store reference to the ServerStore or the LocalStore objects
// Store.saveItem(), for example, is then called in other places
const Store = window.AC_BACKEND === "server" ? ServerStore : LocalStore;

// Ask the browser not to clear this site's storage when space runs low (and, in Safari,
// after a week without a visit). Browsers may still say no.
if (Store.mode === "local") navigator.storage?.persist?.().catch(() => {});
