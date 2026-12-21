# <img src="site/static/logo.svg" alt="" width="40" height="40" align="top"> autoCards
Yet another flashcard app, but as a friend said, "Why not use Quizlet? Oh wait, they want all your money."

## Features
- Create both flashcards and multiple choice quizzes
- A builder that writes a prompt for any AI chat from a short description, then checks the JSON reply and saves it as a deck or quiz
- LaTeX support using KaTeX (bundled, so it works offline)
- Graphs of functions in quiz questions and answer options
- Progress is saved as you study
  - Flashcards: turn on "Track learning" to sort cards into "Got it" and "Still learning" by swiping, then study only the cards you don't know yet
  - Quizzes: the options you picked for each question are saved, so you can leave and pick up where you left off, and you can retry only the ones you got wrong
- Export everything (decks, quizzes, progress and settings) to one file, and import it on another device or in the other version of the app

## Two ways to run it
The same app runs in two modes, and they have the same pages and features. The difference is in where your decks, quizzes and progress are kept.

| | **Web version** (Local mode) | **Folder version** (Flask mode) |
|---|---|---|
| How it runs | A static website | `python app.py` on your computer |
| Where data lives | Your browser's storage | JSON files in `cards/` and `questions/` |
| Setup | None, just open the site | Python and a virtual environment |
| Adding decks and quizzes | The builder (**+ New**) | The builder, or any AI agent or text editor that can write JSON files |
| Using it on other devices | Export on one device, import on the other | Sync the folders yourself (e.g. Git, Subversion, a shared drive), or open it from your phone with `--host 0.0.0.0` |
| Backups | Use **Export** now and then | The files are the backup |

The home page shows which mode you're in ("Local mode" or "Folder mode"). Both use the same export file format, so you can move between them at any time (see [Moving between the two versions](#moving-between-the-two-versions)).

### Option 1: Web version (Local mode)
I have the web version hosted online using GitHub pages. Check it out at [coming soon]()

To run it on your own computer, serve the `site/` folder with a static server that supports clean URLs (opening `quiz` serves `quiz.html`), for example:
```
npx serve site
```

**Things to know about browser storage**
- Each browser (and each device) has its own separate data. Clearing your browser's site data deletes it
- Safari deletes a site's storage after about 7 days without a visit, unless the site was added to the home screen
- The home page shows when you last exported. **Export** regularly to keep a backup

### Option 2: Folder version (Folder mode)
`app.py` serves the same pages, but saves everything as JSON files in the project folder. Use this if you want to keep your decks as files: to have an AI agent write them, edit them by hand, or sync them between computers with your own tools.

#### 1. Create a Python virtual environment and install the dependencies
```
python -m venv pyenv
source pyenv/bin/activate        # on Windows: pyenv\Scripts\activate
pip install -r requirements.txt
```

#### 2. Run the webserver
```
python app.py
```
The first run downloads the Tailwind CSS binary, so it needs internet access. If the download fails, the app still runs using the included `style.css`.

#### 3. Go to http://127.0.0.1:8000 in your browser

#### 4. Add decks and quizzes with **+ New**, or create JSON files in `cards/` and `questions/` by hand or with an agent
Files are reread on every page load, so new or edited files show up when you refresh, with no server restart needed.

- Every JSON file in `cards/` is a flashcard deck and every JSON file in `questions/` is a quiz
- Progress is saved to `cards/progress.json` and `questions/progress.json`, and the "last opened" order to `last_opened.json`
- Decks made with **+ New**, edited, renamed or deleted on the home page, or imported, are written to (or deleted from) these folders too
- `ADDING_CARDS.md` and `ADDING_QUESTIONS.md` are instructions for AI agents, so you can open an agent in this project and ask it to make flashcards or quizzes

#### `app.py` options
- `--port 5000` uses a different port (the default is 8000)
- `--host 0.0.0.0` lets other devices on your network, like your phone, open the app at `http://<your computer's IP>:8000`. Anyone on your network can then also add, rename and delete decks

### Moving between the two versions
- **Folder → Web:** click **Export** in the Folder version (or run `python tools/import_legacy.py`, which writes `autocards-export.json` from the folders without starting the server), then **Import** the file in the Web version
- **Web → Folder:** click **Export** in the Web version, then **Import** the file in the Folder version. Its decks and quizzes are written to `cards/` and `questions/` as normal files

## Making decks and quizzes

### With the builder (both versions)
Click **+ New** on the home page:
1. Pick flashcards or a quiz, describe what it should cover (you can paste your notes), and say how many cards or questions you want. Quizzes also let you choose the number of options, whether questions can have several correct answers, and whether to include graphs
2. Copy the generated prompt into any AI chat
3. Paste the reply back and click **Check**. The builder pulls the JSON out of the reply even if the AI added code fences or text around it, points out mistakes, and shows a preview. If something's wrong, **Copy fix-up prompt** gives you a message to send back to the AI, and **Fix LaTeX backslashes** repairs the most common math mistake
4. **Save** it as a new deck or quiz, or choose an existing one under "Save to" to add to it. Large decks are easier to make in batches of 30 to 50

The builder also accepts a deck or quiz file shared by someone else (each tile's **⋯ → Export** saves one): paste its contents into step 3.

To write one yourself, switch the builder to **Manually** at the top. Add cards (front and back) or questions (the question, its options, which ones are correct, and an optional explanation and graphs) one by one, then **Save**. This always makes a new deck or quiz; to add to an existing one, use **Edit** in its tile's **⋯** menu.

### With an AI agent (Folder version)
Open an agent (Claude Code, Codex, opencode, ...) in this folder and ask it to make a deck or quiz. It follows `ADDING_CARDS.md` or `ADDING_QUESTIONS.md` and writes the file to `cards/` or `questions/`.

### Managing them
Each tile on the home page has a **⋯** menu to edit it (in the same editor as **Manually**: change the title, and change, add or remove cards or questions; your progress on the ones you change is kept), rename it, export just that deck or quiz, or delete it (along with its progress). Decks and quizzes that can't be loaded are listed under **Problems** at the top of the home page, with the reason.

## Export and import
**Export** downloads one file with every deck and quiz, all progress, the "last opened" order and your settings (theme, Track learning, and which months are open). **Import** checks the whole file first and shows what's in it, then offers:
- **Merge:** adds the decks and quizzes in the file, replacing any with the same id, and adds the file's progress to yours. Everything else is kept
- **Replace everything:** first downloads a backup of your current data, then deletes all decks, quizzes and progress (in the Folder version, that includes the files in `cards/` and `questions/`) and loads only what's in the file

## JSON schema
A deck or quiz's id is its file name without `.json` in the Folder version, and is made from its title when it's created in the builder. It's used in the URL and to save progress, so changing it resets its progress (renaming a deck in the app only changes its title). Ids may use letters, numbers, spaces, `_`, `-` and `.`, and can't be `progress`.

Files with mistakes, such as invalid JSON, are skipped and listed under **Problems** on the home page, with the reason. In the Folder version, files that aren't valid JSON are also reported when the server starts and by `curl localhost:8000/api/decks` (or `/api/quizzes`).

### Flashcards (`cards/`)
```
{
    "title": "Example Cards",
    "date": "MM/DD/YYYY",
    "cards": {
        "front": "back",
        "front": "back"
    }
}
```
- `title` and `date` are optional. Without a title, the id is shown
- Every card front must be unique within a deck, because progress is saved by the front of the card. If two cards have the same front, the later one replaces the earlier one

### Quizzes (`questions/`)
```
{
    "title": "Example Quiz",
    "date": "MM/DD/YYYY",
    "questions": [
        {
            "prompt": "Question text",
            "a": "option",
            "b": "option",
            "c": "option",
            "d": "option",
            "correct": ["b"],
            "explanation": "Why b is correct"
        },
        {
            "prompt": "Question with more than one answer",
            "a": "option",
            "b": "option",
            "c": "option",
            "d": "option",
            "correct": ["a", "c"],
            "explanation": "Why a and c are correct"
        }
    ]
}
```
- Each question needs at least two options, using the letters `a` through `j`
- `correct` lists the letters of the correct options. With more than one, the quiz says "Select all that apply" and you have to pick exactly the correct ones
- `explanation` is optional. It's shown under the options once you check your answer, and can contain LaTeX
- Every prompt must be unique within a quiz, because progress is saved by the prompt
- A question can have a `"graph"` drawn under the prompt, and an option can be `{"text": ..., "graph": ...}` instead of a string to show a graph in its answer box (see below)

### Graphs (quizzes only)
```
"graph": "1/(x-2)"
"graph": ["sin(x)", "cos(x)"]
"graph": {
    "functions": ["x^2", {"fn": "1/x", "label": "$\\frac{1}{x}$", "domain": [0, 10]}],
    "x": [-10, 10],
    "y": [-5, 5],
    "pi_ticks": false
}
```
- Functions are written in plain math notation, like `2x^2 - 3x`, `sin(x)/x`, `|x|` or `ln(x-1)`, and are parsed and drawn as SVG by `site/static/graph.js`. `ADDING_QUESTIONS.md` lists everything they support
- `x` defaults to `[-10, 10]`. Without `y`, the range is chosen to fit the functions while cutting off asymptotes

### LaTeX
Use `$...$` for inline math and `$$...$$` for display math. Because the files are JSON, every backslash has to be doubled (eg. `"$\\frac{1}{2}$"` not `"$\frac{1}{2}$"`).

## Keyboard shortcuts
**Flashcards:** Space, Enter, or ↑/↓ flips the card, ←/→ goes to the previous/next card (or marks it "Still learning"/"Got it" while tracking), Z or Backspace undoes a mark, and Esc goes back home.

**Quizzes:** `a`–`j` or `1`–`9` picks an answer, Enter or Space checks it and then moves to the next question, ←/→ goes to the previous/next question, and Esc goes back home.
