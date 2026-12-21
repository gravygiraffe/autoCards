# Greetings agents! If you have been told to add a multiple choice quiz, all you need to do is the following:

## 1. How to write the questions
- Unless otherwise specified, give each question 4 options (`a` through `d`)
- Make the wrong options plausible, and vary which letter holds the correct answer
- A question can have more than one correct answer. The quiz tells the user to "Select all that apply" when it does, and they must pick exactly the correct options to get it right
- Give every question a short `explanation` (1–3 sentences) of why the correct answer is right. Where it helps, briefly say why a tempting wrong option is wrong. Don't just restate the answer, and refer to options by their content rather than their letter


## 2. Create a new json file under `questions/`
Name it something relevant

All json files should follow this schema:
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

- Options use the lowercase letters `a` through `j`, and every question needs at least two
- `correct` is a list of the correct option letters, and every letter in it must be one of the question's options
- Every `prompt` in a quiz must be unique
- `explanation` is a string shown under the options after the user checks their answer, whether they got it right or wrong. It's technically optional, but always include one unless told otherwise

The file name and the prompt of each question are used to save the user's results in `questions/progress.json`, so avoid renaming quiz files or rewording existing prompts unless asked to. The user's answers are saved as option letters, so also avoid reordering the options of existing questions. Don't name a quiz `progress.json`, and don't edit or delete `questions/progress.json`.

### Math (LaTeX)
Prompts, options and explanations can contain LaTeX, which is rendered with KaTeX:
- `$...$` for inline math, e.g. `"prompt": "What is $\\sqrt{16}$?"` or `"a": "$\\dfrac{1}{2}$"`
- `$$...$$` for display math, which is centered on its own line
- `\\$` for a literal dollar sign next to math or in text that might be mistaken for math. Plain prices like `$10 million` are left alone without escaping

Because the file is JSON, every backslash in LaTeX must be doubled: write `\\frac{1}{2}`, not `\frac{1}{2}`. A single backslash either breaks the file or silently changes the text (`\f`, `\n`, `\t`, `\b` and `\r` are JSON escapes, so `\frac` would turn into a form feed followed by `rac`).

Inline fractions are drawn small, as in normal LaTeX. Use `\\dfrac` for full-size ones, which is usually better for answer options. If the LaTeX has a mistake, the question shows it in red instead of the math, so check any math-heavy quiz in the browser. Only use math where it helps; don't wrap ordinary numbers or words in `$`.

### Graphs of functions
A question can show a graph under its prompt, and each option can show a graph too. Add a `"graph"` to the question, or write the option as an object with a `"text"` and/or a `"graph"` instead of a string:
```
{
    "prompt": "Which function is graphed below?",
    "graph": "1/(x-2)",
    "a": "$\\dfrac{1}{x-2}$",
    "b": "$\\dfrac{1}{x+2}$",
    "c": "$x - 2$",
    "d": "$\\ln(x-2)$",
    "correct": ["a"],
    "explanation": "..."
},
{
    "prompt": "Which graph shows $f(x) = \\dfrac{1}{x^2 - 4}$?",
    "a": {"graph": "1/(x^2-4)"},
    "b": {"graph": "1/(x^2+4)"},
    "c": {"graph": "x/(x^2-4)"},
    "d": {"text": "None of these", "graph": "-1/(x^2-4)"},
    "correct": ["a"],
    "explanation": "..."
}
```

A graph is any of:
- One function: `"graph": "x^2"`
- A list of functions drawn together: `"graph": ["sin(x)", "cos(x)"]`
- An object with more settings:
```
"graph": {
    "functions": [
        "x^2",
        {"fn": "1/x", "label": "$\\frac{1}{x}$", "domain": [0, 10]}
    ],
    "x": [-6.2832, 6.2832],
    "y": [-3, 3],
    "pi_ticks": true
}
```
  - `functions`: a list of functions. Each is a string, or an object with `fn` (the function), an optional `label` (shown in a legend under the graph, and can contain LaTeX) and an optional `domain` (`[low, high]`, to only draw that part)
  - `x`: the x range as `[low, high]`. Defaults to `[-10, 10]`
  - `y`: the y range. If you leave it out, it's chosen to fit the functions. The automatic range cuts off asymptotes but not fast-growing functions like $e^x$. When one function's values are much larger than another's, set `y` so both are visible
  - `pi_ticks`: `true` labels the x axis in multiples of π (`π/2`, `π`, ...). Use it for trig functions

The functions are written in plain math notation, not LaTeX, and use `x` as the variable:
- `+ - * / ^` and parentheses. `**` also works for powers, and `-x^2` means `-(x^2)`
- Multiplication can be implied: `2x`, `3(x+1)`, `(x+1)(x-1)`, `x sin(x)`
- `|x|` or `abs(x)` for absolute value
- Constants: `pi` (or `π`), `e`
- Functions (always with parentheses, like `sin(x)`, not `sin x`): `sin cos tan sec csc cot asin acos atan sinh cosh tanh exp ln log log2 sqrt cbrt abs floor ceil round sign min max`. Trig uses radians, `log` is base 10, and `ln` is the natural log
- Write powers of functions as `sin(x)^2`, not `sin^2(x)`. Odd roots of negative numbers work: `x^(1/3)` is drawn for negative x too
- An optional `y =` or `f(x) =` at the start is ignored

Asymptotes, holes and jumps (like `1/(x-2)`, `tan(x)`, `floor(x)`) are detected and drawn without false vertical lines, and functions that only exist on part of the range (like `sqrt(x)` or `ln(x)`) are drawn up to the edge of their domain. If a function has a mistake, the graph shows an error in red instead of that function, so check graph-heavy quizzes in the browser.

When the options are graphs, they're shown two to a row, so keep them simple and give them the same `x` range so they're easy to compare. Don't add a `label` to option graphs if it would give the answer away.

## 3. Check the file
If a quiz file has a mistake (bad JSON, a missing prompt, a `correct` letter that isn't an option, an `explanation` that isn't a string, or a `graph` with a missing function, a misspelled key or a bad range), the app skips it and lists it under "Problems" on the home page, saying why. You can't see the page, so after writing the file, check that it's valid JSON. If the server is running (`python app.py`, port 8000 by default), run `curl -s localhost:8000/api/quizzes` and make sure your quiz's entry has `"data"` and not `"error"`. Otherwise, run `python -m json.tool questions/<file>.json > /dev/null`, which prints nothing if the JSON is valid. The other mistakes listed above are only detected in the browser, so double-check them against the rules in this file.

The rules above are also built into the prompt of the app's "+ New" page (`site/static/new.js`), so if they're changed, change both.
