#!/usr/bin/env python3
"""Serve the autoCards flashcards and quizzes, and save study progress.

Run with:  pyenv/bin/python app.py [--host 0.0.0.0] [--port 8000]

Every JSON file in cards/ (except progress.json) is a flashcard deck, and every
JSON file in questions/ (except progress.json) is a multiple choice quiz.

Pages (rendered by Flask/Jinja from templates/):
  /                    home.html   lists every deck and quiz
  /cards?deck=<id>     cards.html  studies one deck   (script: static/cards.js)
  /quiz?quiz=<id>      quiz.html   takes one quiz     (script: static/quiz.js)

A deck or quiz's id is its file name without .json. Styles come from
static/style.css, which Tailwind generates from the templates and scripts on startup.
"""

import argparse
import json
import math
import os
import sys
import threading
import time
from datetime import datetime
from pathlib import Path

import pytailwindcss
from flask import Flask, abort, jsonify, redirect, render_template, request, url_for
from pytailwindcss.exceptions import PyTailwindCssException

# ---- File Paths ----
ROOT = Path(__file__).resolve().parent
CARDS_DIR = ROOT / "cards"
QUESTIONS_DIR = ROOT / "questions"
TEMPLATES_DIR = ROOT / "templates"
STATIC_DIR = ROOT / "static"
CSS_INPUT = TEMPLATES_DIR / "input.css"
CSS_OUTPUT = STATIC_DIR / "style.css"
# Pinned so every machine builds the same style.css. pytailwindcss downloads this
# version of the standalone Tailwind binary on first run.
TAILWIND_VERSION = "v4.3.3"

# Progress lives next to the decks and quizzes, so it's skipped when loading them.
# Cards:   {"<deck id>": {"<card front>": "got" | "learning"}}
# Quizzes: {"<quiz id>": {"<question prompt>": ["a", "c"]}}  (the option keys picked)
CARD_PROGRESS = CARDS_DIR / "progress.json"
QUIZ_PROGRESS = QUESTIONS_DIR / "progress.json"
LAST_OPENED = ROOT / "last_opened.json"
CARD_STATUSES = {"got", "learning"}

app = Flask(__name__, template_folder=TEMPLATES_DIR, static_folder=STATIC_DIR)

# Flask handles requests on multiple threads; this keeps two quick marks from
# both reading the old file and one overwriting the other's change.
progress_lock = threading.Lock()


# ---- Decks ----

def normalize_cards(raw):
    """Accept either {"front": "back", ...} or [{"front": ..., "back": ...}, ...]."""
    if isinstance(raw, dict):
        return [{"front": str(f), "back": str(b)} for f, b in raw.items()]
    if isinstance(raw, list):
        cards = []
        for card in raw:
            if isinstance(card, dict):
                cards.append({"front": str(card.get("front", "")), "back": str(card.get("back", ""))})
        return cards
    raise ValueError("'cards' must be an object or a list")


def load_json_files(folder, progress_file, parse):
    """Read every JSON file in a folder with `parse`, sorted by title.

    The file name is the item's id in progress.json, so it stays stable even if
    the title is changed. Broken files are skipped with a warning.
    """
    items = []
    for path in sorted(folder.glob("*.json")):
        if path == progress_file:
            continue
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
            items.append(
                {
                    "id": path.stem,
                    "title": data.get("title") or path.stem,
                    "date": data.get("date", ""),
                    **parse(data),
                }
            )
        except (json.JSONDecodeError, ValueError, AttributeError, TypeError) as e:
            print(f"warning: skipping {path.relative_to(ROOT)}: {e}", file=sys.stderr)
    items.sort(key=lambda d: d["title"].lower())
    return items


def load_decks():
    def parse(data):
        return {"cards": normalize_cards(data.get("cards", {}))}

    return load_json_files(CARDS_DIR, CARD_PROGRESS, parse)


# ---- Quizzes ----

OPTION_KEYS = "abcdefghij"
DEFAULT_GRAPH_X = [-10.0, 10.0]
GRAPH_KEYS = {"functions", "x", "y", "pi_ticks"}
GRAPH_FUNCTION_KEYS = {"fn", "label", "domain"}


def is_number(value):
    """True for a finite int or float. Booleans don't count, even though Python treats them as ints."""
    if isinstance(value, bool):
        return False
    if not isinstance(value, (int, float)):
        return False
    return math.isfinite(value)


def number_pair(value, where):
    """Check a [low, high] range, like [-10, 10], and return it as two floats."""
    error = ValueError(f"{where} must be [low, high], two numbers with low < high")
    if not isinstance(value, list) or len(value) != 2:
        raise error
    low, high = value
    if not is_number(low) or not is_number(high):
        raise error
    if low >= high:
        raise error
    return [float(low), float(high)]


def normalize_graph_function(raw, where):
    """Check one function of a graph and fill in its defaults.

    It can be written as just the expression:
        "x^2"
    or as an object with an optional label and domain:
        {"fn": "x^2", "label": "f(x)", "domain": [0, 5]}

    Either way it comes out as {"fn": ..., "label": ..., "domain": ...}, where "label"
    is "" and "domain" is None (draw it across the whole x range) when they're missing.
    """
    # The short form is the same as an object with only "fn".
    if isinstance(raw, str):
        raw = {"fn": raw}
    if not isinstance(raw, dict):
        raise ValueError(f"{where} has a function that isn't a string or an object")

    unknown = set(raw) - GRAPH_FUNCTION_KEYS
    if unknown:
        raise ValueError(f"{where} has a function with unknown keys {sorted(unknown)}")

    fn = raw.get("fn")
    if not isinstance(fn, str) or not fn.strip():
        raise ValueError(f"{where} has a function without an 'fn' expression")

    label = raw.get("label", "")
    if not isinstance(label, str):
        raise ValueError(f"{where} has a function 'label' that isn't a string")

    domain = raw.get("domain")
    if domain is not None:
        domain = number_pair(domain, f"{where} 'domain'")

    return {"fn": fn.strip(), "label": label.strip(), "domain": domain}


def normalize_graph(raw, where):
    """Check the "graph" of a question or option and fill in its defaults.

    A graph can be written in three ways:
        "x^2"                     a single function
        ["x^2", "sin(x)"]         several functions
        {"functions": ..., "x": [-5, 5], "y": [-2, 2], "pi_ticks": true}
                                  functions plus settings (only "functions" is required)

    Each function can be a string or an object (see normalize_graph_function).
    Whichever way it's written, the graph comes out as:
        {
            "functions": [{"fn": ..., "label": ..., "domain": ...}, ...],
            "x": [low, high],           # [-10, 10] if missing
            "y": [low, high] or None,   # None lets static/graph.js pick a range that fits
            "pi_ticks": True or False,  # False if missing
        }

    Only the structure is checked here. The expressions themselves are parsed by
    static/graph.js, which shows any mistakes in red on the page.
    """
    # The two short forms are the same as an object with only "functions".
    if isinstance(raw, (str, list)):
        raw = {"functions": raw}
    if not isinstance(raw, dict):
        raise ValueError(f"{where} has a 'graph' that isn't a string, list or object")

    unknown = set(raw) - GRAPH_KEYS
    if unknown:
        raise ValueError(f"{where} has a 'graph' with unknown keys {sorted(unknown)}")

    # "functions" may also be a single function that isn't wrapped in a list.
    functions = raw.get("functions")
    if isinstance(functions, (str, dict)):
        functions = [functions]
    if not isinstance(functions, list) or len(functions) == 0:
        raise ValueError(f"{where} has a 'graph' without any functions")
    functions = [normalize_graph_function(f, where) for f in functions]

    if "x" in raw:
        x_range = number_pair(raw["x"], f"{where} graph 'x'")
    else:
        x_range = DEFAULT_GRAPH_X

    if "y" in raw:
        y_range = number_pair(raw["y"], f"{where} graph 'y'")
    else:
        y_range = None

    pi_ticks = raw.get("pi_ticks", False)
    if not isinstance(pi_ticks, bool):
        raise ValueError(f"{where} has a 'pi_ticks' that isn't true or false")

    return {"functions": functions, "x": x_range, "y": y_range, "pi_ticks": pi_ticks}


def normalize_option(key, raw, prompt):
    """Check one answer option of a question.

    It can be plain text:
        "Paris"
    or an object with text, a graph, or both:
        {"text": "This one", "graph": "x^2"}

    Either way it comes out as {"key": "a", "text": ..., "graph": ...}, where
    "graph" is None when there isn't one.
    """
    if not isinstance(raw, dict):
        return {"key": key, "text": str(raw), "graph": None}

    where = f"question {prompt!r} option {key!r}"
    unknown = set(raw) - {"text", "graph"}
    if unknown:
        raise ValueError(f"{where} has unknown keys {sorted(unknown)}")

    text = raw.get("text", "")
    if not isinstance(text, str):
        raise ValueError(f"{where} has a 'text' that isn't a string")

    graph = None
    if "graph" in raw:
        graph = normalize_graph(raw["graph"], where)

    if not text.strip() and graph is None:
        raise ValueError(f"{where} needs a 'text' or a 'graph'")
    return {"key": key, "text": text, "graph": graph}


def normalize_question(raw):
    """Check one quiz question and fill in its defaults.

    A question is written as:
        {"prompt": ..., "graph": ..., "a": ..., "b": ..., ..., "correct": ["a"], "explanation": ...}
    where "graph" and "explanation" are optional, the options use the keys a to j,
    and "correct" may also be a single key like "a".

    It comes out as:
        {
            "prompt": ...,
            "graph": ... or None,
            "options": [{"key": "a", "text": ..., "graph": ...}, ...],
            "correct": ["a", ...],   # sorted, lowercase, no repeats
            "explanation": ...,      # "" if missing
        }
    """
    if not isinstance(raw, dict):
        raise ValueError("each question must be an object")

    prompt = str(raw.get("prompt", "")).strip()
    if not prompt:
        raise ValueError("every question needs a 'prompt'")

    graph = None
    if "graph" in raw:
        graph = normalize_graph(raw["graph"], f"question {prompt!r}")

    options = []
    for key in OPTION_KEYS:
        if key in raw:
            options.append(normalize_option(key, raw[key], prompt))
    if len(options) < 2:
        raise ValueError(f"question {prompt!r} needs at least two options")

    correct = raw.get("correct", [])
    if isinstance(correct, str):
        correct = [correct]
    correct = [str(c).lower() for c in correct]
    option_keys = {option["key"] for option in options}
    if not correct or not set(correct) <= option_keys:
        raise ValueError(f"question {prompt!r} has a missing or invalid 'correct' list")

    explanation = raw.get("explanation", "")
    if not isinstance(explanation, str):
        raise ValueError(f"question {prompt!r} has an 'explanation' that isn't a string")

    return {
        "prompt": prompt,
        "graph": graph,
        "options": options,
        "correct": sorted(set(correct)),
        "explanation": explanation.strip(),
    }


def load_quizzes():
    def parse(data):
        questions = data.get("questions", [])
        if not isinstance(questions, list):
            raise ValueError("'questions' must be a list")
        return {"questions": [normalize_question(q) for q in questions]}

    return load_json_files(QUESTIONS_DIR, QUIZ_PROGRESS, parse)


# ---- Progress ----

def load_progress(path):
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (FileNotFoundError, json.JSONDecodeError):
        return {}
    if not isinstance(data, dict):
        return {}
    return data


def save_progress(path, data):
    # Write to a temporary file and then swap it in, so the real file is never
    # left half-written if the server is stopped mid-save.
    tmp = path.with_name(path.name + ".tmp")
    tmp.write_text(json.dumps(data, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    os.replace(tmp, path)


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
    with progress_lock:
        return jsonify(load_progress(path))


def update_progress_response(path, group_key, item_key, value_key, validate):
    """Apply the one change in the request body to a progress file, save it, and send back the result."""
    # Pages send one small change per mark (rather than all of their progress)
    # so that two open tabs or devices don't overwrite each other's marks.
    update = request.get_json(silent=True)
    if not isinstance(update, dict):
        abort(400, "body must be a JSON object")
    with progress_lock:
        data = load_progress(path)
        try:
            apply_update(data, update, group_key, item_key, value_key, validate)
        except ValueError as e:
            abort(400, str(e))
        save_progress(path, data)
    return jsonify(data)


# ---- Last opened ----

def mark_opened(kind, item_id):
    """Record that a deck ("cards") or quiz ("quizzes") was just opened."""
    with progress_lock:
        data = load_progress(LAST_OPENED)
        if not isinstance(data.get(kind), dict):
            data[kind] = {}
        data[kind][item_id] = time.time()
        save_progress(LAST_OPENED, data)


def parse_date(text):
    """Turn a "MM/DD/YYYY" date into a datetime, or None if it's missing or invalid."""
    try:
        return datetime.strptime(str(text).strip(), "%m/%d/%Y")
    except ValueError:
        return None


def sort_by_last_opened(items, opened):
    """Most recently opened first. Never-opened items follow, newest date first,
    and items without a valid date come last, sorted by title."""
    def key(item):
        when = opened.get(item["id"])
        if isinstance(when, (int, float)):
            return (0, -when)
        date = parse_date(item["date"])
        if date is not None:
            return (1, -date.toordinal())
        return (2, 0)

    # sort() is stable, so items with the same key keep their title order.
    return sorted(items, key=key)


def group_by_month(items):
    """Split items into month groups by their date, newest month first, with undated
    items in a final "No date" group. Each group keeps the items' order and pairs every
    item with its index in `items` (the home page's DECKS / QUIZZES position):
      [{"key": "2026-12", "label": "December 2026", "entries": [(index, item), ...]}, ...]
    """
    months = {}
    undated = {"key": "none", "label": "No date", "entries": []}
    for index, item in enumerate(items):
        date = parse_date(item["date"])
        if date is None:
            undated["entries"].append((index, item))
            continue
        key = date.strftime("%Y-%m")
        if key not in months:
            months[key] = {"key": key, "label": date.strftime("%B %Y"), "entries": []}
        months[key]["entries"].append((index, item))

    # "YYYY-MM" keys sort by date, so reversing them puts the newest month first.
    groups = sorted(months.values(), key=lambda group: group["key"], reverse=True)
    if undated["entries"]:
        groups.append(undated)
    return groups


# ---- Routes ----

# Decks and quizzes are read on every request, so new or edited files show up on refresh.

@app.get("/")
def home():
    with progress_lock:
        opened = load_progress(LAST_OPENED)
    card_times = opened.get("cards")
    if not isinstance(card_times, dict):
        card_times = {}
    quiz_times = opened.get("quizzes")
    if not isinstance(quiz_times, dict):
        quiz_times = {}

    decks = sort_by_last_opened(load_decks(), card_times)
    quizzes = sort_by_last_opened(load_quizzes(), quiz_times)
    return render_template(
        "home.html",
        decks=decks,
        quizzes=quizzes,
        deck_months=group_by_month(decks),
        quiz_months=group_by_month(quizzes),
    )


def find(items, item_id):
    return next((item for item in items if item["id"] == item_id), None)


@app.get("/cards")
def cards():
    deck = find(load_decks(), request.args.get("deck", ""))
    if deck is None:
        return redirect(url_for("home"))
    mark_opened("cards", deck["id"])
    return render_template("cards.html", deck=deck)


@app.get("/quiz")
def quiz():
    found = find(load_quizzes(), request.args.get("quiz", ""))
    if found is None:
        return redirect(url_for("home"))
    mark_opened("quizzes", found["id"])
    return render_template("quiz.html", quiz=found)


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


@app.after_request
def no_cache(response):
    # Always fetch fresh decks, styles, scripts and progress instead of a stale cached copy.
    response.headers["Cache-Control"] = "no-store"
    return response


# ---- Startup ----

def build_css():
    """Compile the Tailwind classes used by the pages into static/style.css.

    Tailwind only includes classes it finds written out in templates/*.html and
    static/*.js (see templates/input.css), so classes must appear there as complete strings.
    """
    STATIC_DIR.mkdir(exist_ok=True)
    try:
        pytailwindcss.run(
            ["--input", str(CSS_INPUT), "--output", str(CSS_OUTPUT), "--minify"],
            cwd=TEMPLATES_DIR,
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
    decks = load_decks()
    quizzes = load_quizzes()
    card_count = sum(len(d["cards"]) for d in decks)
    question_count = sum(len(q["questions"]) for q in quizzes)
    print(f"Loaded {len(decks)} deck(s), {card_count} card(s)")
    print(f"Loaded {len(quizzes)} quiz(zes), {question_count} question(s)")
    app.run(host=args.host, port=args.port)


if __name__ == "__main__":
    main()
