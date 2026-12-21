#!/usr/bin/env python3
"""Serve autoCards in Folder mode: decks, quizzes and progress live in cards/ and questions/.

Run with:  pyenv/bin/python app.py [--host 0.0.0.0] [--port 8000]

The pages are the static site in site/ (the same files GitHub Pages publishes). This server
hands them out with its own config.js, which switches them from browser storage to the API
below. Every JSON file in cards/ (except progress.json) is a flashcard deck, and every JSON
file in questions/ (except progress.json) is a multiple choice quiz. A deck or quiz's id is
its file name without .json.

Files are sent to the page as they are: the schema is checked in the browser by
site/static/schema.js, and broken files are listed under "Problems" on the home page.

API:
  GET    /api/decks, /api/quizzes            every file: [{"id", "data"} | {"id", "error"}]
  GET    /api/decks/<id>, /api/quizzes/<id>  one file's JSON
  PUT    /api/decks/<id>, /api/quizzes/<id>  write a file
  DELETE /api/decks/<id>, /api/quizzes/<id>  delete a file
  GET    /api/progress, /api/quiz-progress   progress
  POST   /api/progress, /api/quiz-progress   apply one change to progress
  GET    /api/opened                         when each deck and quiz was last opened
  POST   /api/opened                         {"kind": "cards" | "quizzes", "id": ...}
  GET    /api/export                         everything as one export file
  POST   /api/import?mode=merge|replace      load an export file
"""

import argparse
import json
import math
import os
import re
import sys
import threading
import time
from pathlib import Path

import pytailwindcss
from flask import Flask, Response, abort, jsonify, redirect, request, send_from_directory
from pytailwindcss.exceptions import PyTailwindCssException

# ---- File Paths ----
ROOT = Path(__file__).resolve().parent
CARDS_DIR = ROOT / "cards"
QUESTIONS_DIR = ROOT / "questions"
SITE_DIR = ROOT / "site"
TAILWIND_DIR = ROOT / "tailwind"
CSS_INPUT = TAILWIND_DIR / "input.css"
CSS_OUTPUT = SITE_DIR / "static" / "style.css"
# Pinned so every machine builds the same style.css. pytailwindcss downloads this
# version of the standalone Tailwind binary on first run.
TAILWIND_VERSION = "v4.3.3"

# Progress lives next to the decks and quizzes, so it's skipped when loading them.
# Cards:   {"<deck id>": {"<card front>": "got" | "learning"}}
# Quizzes: {"<quiz id>": {"<question prompt>": ["a", "c"]}}  (the option keys picked)
CARD_PROGRESS = CARDS_DIR / "progress.json"
QUIZ_PROGRESS = QUESTIONS_DIR / "progress.json"
# {"cards": {"<deck id>": <seconds since 1970>}, "quizzes": {...}}
LAST_OPENED = ROOT / "last_opened.json"
CARD_STATUSES = {"got", "learning"}
OPTION_KEYS = "abcdefghij"

# The store's "kind" names (see site/static/store.js), with where each kind is kept.
KINDS = {
    "cards": {"folder": CARDS_DIR, "progress": CARD_PROGRESS, "export_key": "decks"},
    "quizzes": {"folder": QUESTIONS_DIR, "progress": QUIZ_PROGRESS, "export_key": "quizzes"},
}
URL_KINDS = {"decks": "cards", "quizzes": "quizzes"}

# Ids become file names, so only allow characters that are safe in one, with no slashes or
# leading dot. Kept in sync with ID_PATTERN in site/static/schema.js.
ID_PATTERN = re.compile(r"[A-Za-z0-9][A-Za-z0-9 _.-]{0,99}")
EXPORT_VERSION = 1

app = Flask(__name__, static_folder=SITE_DIR, static_url_path="")
# Card order comes from the order of the keys in each deck's "cards" object, so keep it.
app.json.sort_keys = False

# Flask handles requests on multiple threads; this keeps two quick changes from both
# reading the old file and one overwriting the other.
data_lock = threading.Lock()


# ---- Files ----

def read_json(path, default):
    """A JSON file's contents, or `default` if it's missing, broken or the wrong type."""
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (FileNotFoundError, json.JSONDecodeError, UnicodeDecodeError):
        return default
    return data if isinstance(data, type(default)) else default


def write_json(path, data, indent=2):
    # Write to a temporary file and then swap it in, so the real file is never
    # left half-written if the server is stopped mid-save.
    tmp = path.with_name(path.name + ".tmp")
    tmp.write_text(json.dumps(data, indent=indent, ensure_ascii=False) + "\n", encoding="utf-8")
    os.replace(tmp, path)


def is_valid_id(item_id):
    return isinstance(item_id, str) and ID_PATTERN.fullmatch(item_id) is not None and item_id.lower() != "progress"


def item_files(kind):
    """The deck or quiz files of one kind, sorted by id."""
    info = KINDS[kind]
    return [path for path in sorted(info["folder"].glob("*.json")) if path != info["progress"]]


def read_items(kind):
    """Every deck or quiz file as {"id", "data"}, or {"id", "error"} if it isn't valid JSON."""
    items = []
    for path in item_files(kind):
        try:
            items.append({"id": path.stem, "data": json.loads(path.read_text(encoding="utf-8"))})
        except (json.JSONDecodeError, UnicodeDecodeError) as e:
            items.append({"id": path.stem, "error": f"invalid JSON: {e}"})
    return items


def find_item_file(kind, item_id):
    """The existing file for an id, or None. Looked up by listing the folder, so an id can't
    point outside it."""
    return next((path for path in item_files(kind) if path.stem == item_id), None)


def item_path(kind, item_id):
    return KINDS[kind]["folder"] / f"{item_id}.json"


def write_item(kind, item_id, data):
    # Decks and quizzes are indented by 4 like the hand-written ones; progress files by 2.
    write_json(item_path(kind, item_id), data, indent=4)


# ---- Progress ----

def card_status(value):
    if value not in CARD_STATUSES:
        raise ValueError(f"'status' must be one of {sorted(CARD_STATUSES)} or null")
    return value


def quiz_selection(value):
    error = ValueError(f"'selected' must be a non-empty list of option keys ({', '.join(OPTION_KEYS)}) or null")
    if not isinstance(value, list) or len(value) == 0:
        raise error
    for key in value:
        # list() so that "" or "ab" don't count as being "in" the string "abcdefghij".
        if not isinstance(key, str) or key not in list(OPTION_KEYS):
            raise error
    return sorted(set(value))


def apply_update(data, update, group_key, item_key, value_key, validate):
    """Apply one change sent by a page to the progress data (in place).

    For cards (group_key "deck", item_key "card", value_key "status"):
      {"deck": id, "card": front, "status": "got" | "learning"}  marks a card
      {"deck": id, "card": front, "status": null}                clears a card's mark
      {"deck": id, "reset": true}                                clears the whole deck
    For quizzes (group_key "quiz", item_key "question", value_key "selected"):
      {"quiz": id, "question": prompt, "selected": ["a", "c"]}   saves the picked options
      {"quiz": id, "question": prompt, "selected": null}         clears a question's answer
      {"quiz": id, "reset": true}                                clears the whole quiz
    Same rules as applyUpdate in site/static/store.js.
    """
    group = update.get(group_key)
    if not isinstance(group, str):
        raise ValueError(f"'{group_key}' must be a string")

    if update.get("reset") is True:
        data.pop(group, None)
        return

    item = update.get(item_key)
    value = update.get(value_key)
    if not isinstance(item, str):
        raise ValueError(f"'{item_key}' must be a string")
    if value is not None:
        value = validate(value)

    if not isinstance(data.get(group), dict):
        data[group] = {}
    if value:
        data[group][item] = value
    else:
        data[group].pop(item, None)
    # Don't leave empty groups behind in the file.
    if not data[group]:
        del data[group]


def read_progress_response(path):
    """Send a progress file to the page."""
    with data_lock:
        return jsonify(read_json(path, {}))


def update_progress_response(path, group_key, item_key, value_key, validate):
    """Apply the one change in the request body to a progress file, save it, and send back the result."""
    # Pages send one small change per mark (rather than all of their progress)
    # so that two open tabs or devices don't overwrite each other's marks.
    update = request.get_json(silent=True)
    if not isinstance(update, dict):
        abort(400, "body must be a JSON object")
    with data_lock:
        data = read_json(path, {})
        try:
            apply_update(data, update, group_key, item_key, value_key, validate)
        except ValueError as e:
            abort(400, str(e))
        write_json(path, data)
    return jsonify(data)


# ---- Last opened ----

def read_opened():
    data = read_json(LAST_OPENED, {})
    return {kind: data[kind] if isinstance(data.get(kind), dict) else {} for kind in KINDS}


# ---- Export / import ----

def build_export(cards_dir=CARDS_DIR, questions_dir=QUESTIONS_DIR, last_opened=LAST_OPENED):
    """Everything in the folders as one export file (the format is described in
    site/static/store.js). Returns (export, problems), where problems lists the files that
    were left out because they aren't valid JSON. Also used by tools/import_legacy.py."""
    export = {
        "app": "autoCards",
        "version": EXPORT_VERSION,
        "exportedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "decks": {},
        "quizzes": {},
        "progress": {},
        "lastOpened": {},
        "settings": {},
    }
    problems = []
    folders = {"cards": Path(cards_dir), "quizzes": Path(questions_dir)}
    for kind, folder in folders.items():
        progress_file = folder / "progress.json"
        items = export[KINDS[kind]["export_key"]]
        for path in sorted(folder.glob("*.json")):
            if path == progress_file:
                continue
            try:
                items[path.stem] = json.loads(path.read_text(encoding="utf-8"))
            except (json.JSONDecodeError, UnicodeDecodeError) as e:
                problems.append(f"{path}: invalid JSON: {e}")
        export["progress"][kind] = read_json(progress_file, {})

    opened = read_json(Path(last_opened), {})
    export["lastOpened"] = {kind: opened[kind] if isinstance(opened.get(kind), dict) else {} for kind in KINDS}
    return export, problems


def section(data, key, where):
    value = data.get(key, {})
    if not isinstance(value, dict):
        raise ValueError(f"'{where}' must be an object")
    return value


def check_import(data):
    """Check the parts of an export file the server writes, and return them cleaned up:
    {"items": {kind: {id: data}}, "progress": {kind: {...}}, "lastOpened": {kind: {...}}}.
    The decks and quizzes themselves were already checked by the page (schema.js)."""
    if not isinstance(data, dict) or data.get("app") != "autoCards":
        raise ValueError("not an autoCards export file")
    version = data.get("version")
    if not isinstance(version, int) or version > EXPORT_VERSION:
        raise ValueError(f"unsupported export version {version!r}")

    result = {"items": {}, "progress": {}, "lastOpened": {}}
    progress = section(data, "progress", "progress")
    opened = section(data, "lastOpened", "lastOpened")
    validators = {"cards": card_status, "quizzes": quiz_selection}
    for kind, info in KINDS.items():
        items = section(data, info["export_key"], info["export_key"])
        for item_id, item in items.items():
            if not is_valid_id(item_id):
                raise ValueError(f"{info['export_key']}: {item_id!r} isn't a valid id")
            if not isinstance(item, dict):
                raise ValueError(f"{info['export_key']}: {item_id} must be an object")
        result["items"][kind] = items

        groups = section(progress, kind, f"progress.{kind}")
        for group, entries in groups.items():
            if not isinstance(entries, dict):
                raise ValueError(f"progress.{kind}: {group!r} must be an object")
            for value in entries.values():
                validators[kind](value)
        result["progress"][kind] = groups

        times = section(opened, kind, f"lastOpened.{kind}")
        result["lastOpened"][kind] = {
            item_id: when for item_id, when in times.items()
            if isinstance(when, (int, float)) and not isinstance(when, bool) and math.isfinite(when)
        }
    return result


def run_import(checked, replace):
    """Write a checked import. Replace deletes every deck and quiz file first."""
    for kind, info in KINDS.items():
        if replace:
            for path in item_files(kind):
                path.unlink()
        for item_id, item in checked["items"][kind].items():
            write_item(kind, item_id, item)

        if replace:
            progress = checked["progress"][kind]
        else:
            progress = read_json(info["progress"], {})
            for group, entries in checked["progress"][kind].items():
                current = progress.get(group)
                progress[group] = {**(current if isinstance(current, dict) else {}), **entries}
        write_json(info["progress"], progress)

    opened = {kind: {} for kind in KINDS} if replace else read_opened()
    for kind in KINDS:
        for item_id, when in checked["lastOpened"][kind].items():
            if not when <= opened[kind].get(item_id, -math.inf):
                opened[kind][item_id] = when
    write_json(LAST_OPENED, opened)


# ---- Pages ----

@app.get("/")
def home():
    return send_from_directory(SITE_DIR, "index.html")


@app.get("/config.js")
def config():
    # Overrides site/config.js, so the pages use this server instead of browser storage.
    return Response('window.AC_BACKEND = "server";\n', mimetype="text/javascript")


# The old page addresses, so bookmarks keep working.
@app.get("/cards")
def old_cards():
    return redirect(f"cards.html?{request.query_string.decode()}")


@app.get("/quiz")
def old_quiz():
    return redirect(f"quiz.html?{request.query_string.decode()}")


# ---- Decks and quizzes ----

def kind_for(url_kind):
    if url_kind not in URL_KINDS:
        abort(404)
    return URL_KINDS[url_kind]


@app.get("/api/<url_kind>")
def list_items(url_kind):
    kind = kind_for(url_kind)
    with data_lock:
        return jsonify(read_items(kind))


@app.get("/api/<url_kind>/<item_id>")
def get_item(url_kind, item_id):
    kind = kind_for(url_kind)
    with data_lock:
        path = find_item_file(kind, item_id)
        if path is None:
            abort(404, "no such deck or quiz")
        try:
            return jsonify(json.loads(path.read_text(encoding="utf-8")))
        except (json.JSONDecodeError, UnicodeDecodeError) as e:
            abort(422, f"invalid JSON: {e}")


@app.put("/api/<url_kind>/<item_id>")
def put_item(url_kind, item_id):
    kind = kind_for(url_kind)
    if not is_valid_id(item_id):
        abort(400, "ids may only use letters, numbers, spaces, '_', '-' and '.', and can't be 'progress'")
    data = request.get_json(silent=True)
    if not isinstance(data, dict):
        abort(400, "body must be a JSON object")
    with data_lock:
        write_item(kind, item_id, data)
    return "", 204


@app.delete("/api/<url_kind>/<item_id>")
def delete_item(url_kind, item_id):
    kind = kind_for(url_kind)
    with data_lock:
        path = find_item_file(kind, item_id)
        if path is None:
            abort(404, "no such deck or quiz")
        path.unlink()
    return "", 204


# ---- Progress ----

@app.get("/api/progress")
def get_progress():
    return read_progress_response(CARD_PROGRESS)


@app.post("/api/progress")
def update_progress():
    return update_progress_response(CARD_PROGRESS, "deck", "card", "status", card_status)


@app.get("/api/quiz-progress")
def get_quiz_progress():
    return read_progress_response(QUIZ_PROGRESS)


@app.post("/api/quiz-progress")
def update_quiz_progress():
    return update_progress_response(QUIZ_PROGRESS, "quiz", "question", "selected", quiz_selection)


@app.get("/api/opened")
def get_opened():
    with data_lock:
        return jsonify(read_opened())


@app.post("/api/opened")
def mark_opened():
    body = request.get_json(silent=True)
    if not isinstance(body, dict) or body.get("kind") not in KINDS or not isinstance(body.get("id"), str):
        abort(400, "body must be {\"kind\": \"cards\" | \"quizzes\", \"id\": ...}")
    with data_lock:
        data = read_opened()
        data[body["kind"]][body["id"]] = time.time()
        write_json(LAST_OPENED, data)
    return "", 204


# ---- Export / import ----

@app.get("/api/export")
def export_all():
    with data_lock:
        export, _ = build_export()
    return jsonify(export)


@app.post("/api/import")
def import_all():
    mode = request.args.get("mode")
    if mode not in ("merge", "replace"):
        abort(400, "mode must be 'merge' or 'replace'")
    try:
        checked = check_import(request.get_json(silent=True))
    except ValueError as e:
        abort(400, str(e))
    with data_lock:
        run_import(checked, replace=mode == "replace")
    return "", 204


@app.after_request
def no_cache(response):
    # Always fetch fresh decks, styles, scripts and progress instead of a stale cached copy.
    response.headers["Cache-Control"] = "no-store"
    return response


# ---- Startup ----

def build_css():
    """Compile the Tailwind classes used by the pages into site/static/style.css.

    Tailwind only includes classes it finds written out in site/*.html and
    site/static/*.js (see tailwind/input.css), so classes must appear there as complete strings.
    """
    CSS_OUTPUT.parent.mkdir(parents=True, exist_ok=True)
    try:
        pytailwindcss.run(
            ["--input", str(CSS_INPUT), "--output", str(CSS_OUTPUT), "--minify"],
            cwd=TAILWIND_DIR,
            auto_install=True,
            version=TAILWIND_VERSION,
        )
    except (PyTailwindCssException, OSError) as e:
        # Usually no internet on the first run; the committed style.css still works.
        print(f"warning: couldn't get Tailwind, style.css not rebuilt: {e}", file=sys.stderr)


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--host", default="127.0.0.1",
                        help="address to listen on (use 0.0.0.0 to allow other devices, e.g. your phone)")
    parser.add_argument("--port", type=int, default=8000)
    args = parser.parse_args()

    build_css()
    for kind, label in (("cards", "deck"), ("quizzes", "quiz")):
        items = read_items(kind)
        for item in items:
            if "error" in item:
                print(f"warning: {KINDS[kind]['folder'].name}/{item['id']}.json: {item['error']}", file=sys.stderr)
        print(f"Found {len(items)} {label} file(s) in {KINDS[kind]['folder'].name}/")
    app.run(host=args.host, port=args.port)


if __name__ == "__main__":
    main()
