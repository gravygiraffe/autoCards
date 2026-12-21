#!/usr/bin/env python3
"""Turn the cards/ and questions/ folders into one autoCards export file.

Import the file on the home page of the web version (Import, then Merge or Replace
everything) to bring over every deck, quiz, their progress and the "last opened" order.

Run with:  pyenv/bin/python tools/import_legacy.py [output.json]
           [--cards DIR] [--questions DIR] [--last-opened FILE]
"""

import argparse
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import app


def main():
    # Parse the command line arugments
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("output", nargs="?", default="autocards-export.json", help="file to write (default: %(default)s)")
    parser.add_argument("--cards", default=app.CARDS_DIR, type=Path, help="deck folder (default: cards/)")
    parser.add_argument("--questions", default=app.QUESTIONS_DIR, type=Path, help="quiz folder (default: questions/)")
    parser.add_argument("--last-opened", default=app.LAST_OPENED, type=Path, help="default: last_opened.json")
    args = parser.parse_args()


    export, problems = app.build_export(args.cards, args.questions, args.last_opened)
    for problem in problems:
        print(f"warning: skipped {problem}", file=sys.stderr)

    # Write the json to the file provided in a user argument
    Path(args.output).write_text(json.dumps(export, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    print(f"Wrote {len(export['decks'])} deck(s) and {len(export['quizzes'])} quiz(zes) to {args.output}")


if __name__ == "__main__":
    main()
