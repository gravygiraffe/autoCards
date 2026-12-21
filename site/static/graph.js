// Graphs of functions for quiz questions and answer options, drawn as SVG. Loaded after
// common.js (for setRichText) and before quiz.js, which calls renderGraph().
//
// A graph spec comes from normalize_graph() in app.py:
//   { functions: [{ fn, label, domain }], x: [lo, hi], y: [lo, hi] | null, pi_ticks }
// Each fn is a math expression in x, like "x^2 - 3x", "1/(x-2)" or "2sin(x)", turned into
// a JavaScript function by parseExpression() below. Without a y range, one is picked from
// the functions' values that leaves out the parts running off toward an asymptote.

// ---- Expression parser ----
// Supports + - * / ^ (or **), parentheses, |x| for absolute value, implicit multiplication
// ("2x", "3(x+1)", "x sin(x)"), an optional "y =" or "f(x) =" in front, the constants pi
// (or π), e and tau, and the functions below (trig in radians, log is base 10, ln is natural).

const GRAPH_FUNCTIONS = {
  sin: Math.sin,
  cos: Math.cos,
  tan: Math.tan,
  sec: (x) => 1 / Math.cos(x),
  csc: (x) => 1 / Math.sin(x),
  cot: (x) => 1 / Math.tan(x),
  asin: Math.asin,
  acos: Math.acos,
  atan: Math.atan,
  arcsin: Math.asin,
  arccos: Math.acos,
  arctan: Math.atan,
  sinh: Math.sinh,
  cosh: Math.cosh,
  tanh: Math.tanh,
  exp: Math.exp,
  ln: Math.log,
  log: Math.log10,
  log10: Math.log10,
  log2: Math.log2,
  sqrt: Math.sqrt,
  cbrt: Math.cbrt,
  abs: Math.abs,
  floor: Math.floor,
  ceil: Math.ceil,
  round: Math.round,
  sign: Math.sign,
  sgn: Math.sign,
};
const GRAPH_VARIADIC = { min: Math.min, max: Math.max };
const GRAPH_CONSTANTS = { pi: Math.PI, "π": Math.PI, e: Math.E, tau: 2 * Math.PI };
// Every name, longest first, so a run of letters like "xsin" or "pix" can be split up.
const GRAPH_NAMES = ["x", ...Object.keys(GRAPH_FUNCTIONS), ...Object.keys(GRAPH_VARIADIC), ...Object.keys(GRAPH_CONSTANTS)]
  .sort((a, b) => b.length - a.length);

// b^p, but with real odd roots of negative numbers: (-8)^(1/3) = -2 and (-8)^(2/3) = 4.
function realPower(b, p) {
  if (b >= 0 || Number.isInteger(p)) return Math.pow(b, p);
  for (let q = 3; q <= 15; q += 2) {
    const n = p * q;
    if (Math.abs(n - Math.round(n)) < 1e-9) return (Math.round(n) % 2 ? -1 : 1) * Math.pow(-b, p);
  }
  return NaN;
}

function tokenize(text) {
  const tokens = [];
  const number = /(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/y;
  const letters = /[a-zA-Zπ]+(?:10|2)?/y;
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    number.lastIndex = i;
    letters.lastIndex = i;
    if (number.test(text)) {
      tokens.push({ type: "num", value: Number(text.slice(i, number.lastIndex)), pos: i });
      i = number.lastIndex;
    } else if (letters.test(text)) {
      // Split the run into known names, e.g. "xsin" into "x" and "sin".
      let run = text.slice(i, letters.lastIndex);
      let pos = i;
      while (run) {
        const name = GRAPH_NAMES.find((n) => run.toLowerCase().startsWith(n));
        if (!name) throw new Error(`unknown name "${run}" at position ${pos + 1}`);
        tokens.push({ type: "name", value: name, pos });
        run = run.slice(name.length);
        pos += name.length;
      }
      i = letters.lastIndex;
    } else if (text.startsWith("**", i)) {
      tokens.push({ type: "op", value: "^", pos: i });
      i += 2;
    } else if ("+-*/^(),|".includes(ch)) {
      tokens.push({ type: "op", value: ch, pos: i });
      i++;
    } else if ("−–".includes(ch)) {
      tokens.push({ type: "op", value: "-", pos: i });
      i++;
    } else if ("·×⋅".includes(ch)) {
      tokens.push({ type: "op", value: "*", pos: i });
      i++;
    } else {
      throw new Error(`unexpected "${ch}" at position ${i + 1}`);
    }
  }
  return tokens;
}

// Compile an expression in x into a function of x. Throws an Error explaining any mistake.
// Values outside a function's domain (sqrt(-1), ln(0), 1/0) come out as NaN or ±Infinity.
function parseExpression(source) {
  const text = source.replace(/^\s*(?:y|[a-zA-Z]\s*\(\s*x\s*\))\s*=/, "");
  const tokens = tokenize(text);
  let i = 0;
  let absDepth = 0; // inside |...|, a "|" closes it rather than starting a new one

  const peek = () => tokens[i];
  const isOp = (value) => peek()?.type === "op" && peek().value === value;
  const where = () => (peek() ? `at position ${peek().pos + 1}` : "at the end");
  const expect = (value) => {
    if (!isOp(value)) throw new Error(`expected "${value}" ${where()}`);
    i++;
  };
  // Whether the next token can start a term multiplied by the one before it ("2x", "x(x+1)").
  const startsTerm = () => {
    const t = peek();
    if (!t) return false;
    if (t.type !== "op") return true;
    return t.value === "(" || (t.value === "|" && absDepth === 0);
  };

  function sum() {
    let left = product();
    while (isOp("+") || isOp("-")) {
      const op = tokens[i++].value;
      const a = left;
      const b = product();
      left = op === "+" ? (x) => a(x) + b(x) : (x) => a(x) - b(x);
    }
    return left;
  }

  function product() {
    let left = unary();
    for (;;) {
      const a = left;
      if (isOp("*") || isOp("/")) {
        const op = tokens[i++].value;
        const b = unary();
        left = op === "*" ? (x) => a(x) * b(x) : (x) => a(x) / b(x);
      } else if (startsTerm()) {
        const b = power();
        left = (x) => a(x) * b(x);
      } else {
        return left;
      }
    }
  }

  // Unary minus binds looser than ^, so -x^2 is -(x^2).
  function unary() {
    if (isOp("-")) {
      i++;
      const a = unary();
      return (x) => -a(x);
    }
    if (isOp("+")) {
      i++;
      return unary();
    }
    return power();
  }

  // Right associative: 2^3^2 is 2^(3^2). The exponent may be negative: 2^-x.
  function power() {
    const base = primary();
    if (!isOp("^")) return base;
    i++;
    const exponent = unary();
    return (x) => realPower(base(x), exponent(x));
  }

  function primary() {
    const t = peek();
    if (!t) throw new Error("the expression ends too soon");
    i++;
    if (t.type === "num") return () => t.value;
    if (t.type === "name") {
      if (t.value === "x") return (x) => x;
      if (t.value in GRAPH_CONSTANTS) {
        const c = GRAPH_CONSTANTS[t.value];
        return () => c;
      }
      return call(t.value);
    }
    if (t.value === "(") {
      const saved = absDepth;
      absDepth = 0;
      const inner = sum();
      absDepth = saved;
      expect(")");
      return inner;
    }
    if (t.value === "|") {
      absDepth++;
      const inner = sum();
      absDepth--;
      expect("|");
      return (x) => Math.abs(inner(x));
    }
    i--;
    throw new Error(`unexpected "${t.value}" ${where()}`);
  }

  function call(name) {
    if (!isOp("(")) throw new Error(`${name} needs parentheses, like ${name}(x) ${where()}`);
    i++;
    const saved = absDepth;
    absDepth = 0;
    const args = [sum()];
    while (isOp(",")) {
      i++;
      args.push(sum());
    }
    absDepth = saved;
    expect(")");
    if (name in GRAPH_VARIADIC) {
      const f = GRAPH_VARIADIC[name];
      return (x) => f(...args.map((a) => a(x)));
    }
    if (args.length !== 1) throw new Error(`${name} takes one argument`);
    const f = GRAPH_FUNCTIONS[name];
    const a = args[0];
    return (x) => f(a(x));
  }

  if (!tokens.length) throw new Error("the expression is empty");
  const result = sum();
  if (peek()) throw new Error(`unexpected "${peek().value}" ${where()}`);
  return result;
}

// ---- Ranges and ticks ----
const AUTO_Y_SAMPLES = 400;

// The y range that fits one function. The middle 90% of its values always fits; the highest
// and lowest values are included too unless they run far beyond that (an asymptote), in
// which case that side is cut off a little past the 90%. Returns null if it has no values.
function curveYRange({ f, lo, hi }, [xLo, xHi]) {
  const ys = [];
  for (let k = 0; k <= AUTO_Y_SAMPLES; k++) {
    const x = xLo + ((xHi - xLo) * k) / AUTO_Y_SAMPLES;
    if (x < lo || x > hi) continue;
    const y = f(x);
    if (Number.isFinite(y)) ys.push(y);
  }
  if (!ys.length) return null;
  ys.sort((a, b) => a - b);
  const quantile = (p) => ys[Math.round(p * (ys.length - 1))];
  const q05 = quantile(0.05);
  const q95 = quantile(0.95);
  const spread = q95 - q05;
  return [
    ys[0] >= q05 - 2 * spread ? ys[0] : q05 - spread / 2,
    ys.at(-1) <= q95 + 2 * spread ? ys.at(-1) : q95 + spread / 2,
  ];
}

// A y range that fits every function (each judged on its own, so one function's asymptote
// isn't hidden by another's large values), with a little room around it.
function autoYRange(curves, xRange) {
  const ranges = curves.map((c) => curveYRange(c, xRange)).filter(Boolean);
  if (!ranges.length) return [-1, 1];
  let lo = Math.min(...ranges.map((r) => r[0]));
  let hi = Math.max(...ranges.map((r) => r[1]));

  if (hi - lo < 1e-9 * Math.max(1, Math.abs(hi))) {
    const pad = Math.max(1, Math.abs(hi) * 0.1);
    return [lo - pad, hi + pad];
  }
  // Show the x axis when it's nearly in view anyway.
  if (lo > 0 && lo < (hi - lo) / 2) lo = 0;
  if (hi < 0 && -hi < (hi - lo) / 2) hi = 0;
  const pad = (hi - lo) * 0.06;
  return [lo - pad, hi + pad];
}

// A round step (1, 2 or 5 times a power of ten) giving about `count` ticks over `span`.
function niceStep(span, count) {
  const raw = span / Math.max(count, 1);
  const magnitude = 10 ** Math.floor(Math.log10(raw));
  const m = raw / magnitude;
  return (m < 1.5 ? 1 : m < 3 ? 2 : m < 7 ? 5 : 10) * magnitude;
}

function ticksBetween(lo, hi, step) {
  const ticks = [];
  for (let n = Math.ceil(lo / step - 1e-9); n * step <= hi + step * 1e-9; n++) ticks.push(n * step);
  return ticks;
}

const compactFormat = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 });

function formatTick(value, step) {
  if (Math.abs(value) < step * 1e-6) return "0";
  let text;
  if (Math.abs(value) >= 1e5) text = compactFormat.format(value);
  else if (Math.abs(value) < 1e-3) text = value.toExponential(0);
  else text = value.toFixed(Math.max(0, -Math.floor(Math.log10(step) + 1e-9)));
  return text.replace("-", "\u2212");
}

// Ticks at multiples of π (or π/2, π/4), labeled like "−π", "π/2" and "3π/2".
function piTicks(lo, hi, count) {
  let step = niceStep((hi - lo) / Math.PI, count);
  if (step < 0.5) step = 0.25;
  else if (step < 1) step = 0.5;
  return ticksBetween(lo / Math.PI, hi / Math.PI, step).map((t) => {
    const quarters = Math.round(t * 4);
    let num = quarters;
    let den = 4;
    while (den > 1 && num % 2 === 0) {
      num /= 2;
      den /= 2;
    }
    let label;
    if (num === 0) label = "0";
    else label = `${Math.abs(num) === 1 ? "" : Math.abs(num)}π${den > 1 ? `/${den}` : ""}`;
    if (num < 0) label = `\u2212${label}`;
    return { value: t * Math.PI, label };
  });
}

// ---- Tracing curves ----
// Curves are sampled once per pixel. Wherever neighboring samples jump by more than a few
// pixels, the gap is split in half again and again, which draws steep parts smoothly and
// tells real jumps (asymptotes, floor(x), 1/x at 0) apart from steep continuous curves: a
// continuous curve's jump shrinks as the gap does, but a real jump never does, so the line
// is lifted there instead of drawing a vertical line across the graph. Parts entirely above
// or below the graph are skipped, and the edges of a domain (sqrt(x) at 0, ln(x) at 0) are
// found by bisection so the curve reaches them.
const TRACE_TOLERANCE = 4;  // px a segment may jump before it's split
const TRACE_CONNECT = 6;    // px jump still drawn once it can't be split any further
const TRACE_DEPTH = 12;     // times a one-pixel gap can be halved
const TRACE_BUDGET = 200000; // evaluations per curve, for wildly oscillating functions

function traceCurve(f, x0, x1, toPx, toPy, plot) {
  const parts = [];
  let open = false;
  let budget = TRACE_BUDGET;
  const side = (py) => (py < plot.top ? -1 : py > plot.bottom ? 1 : 0);
  const point = (x, y) => `${toPx(x).toFixed(1)} ${toPy(y).toFixed(1)}`;
  const lineTo = (ax, ay, bx, by) => {
    if (!open) parts.push(`M${point(ax, ay)}`);
    parts.push(`L${point(bx, by)}`);
    open = true;
  };
  const evaluate = (x) => {
    budget--;
    return f(x);
  };

  // The last x between a (finite) and b (not) where f is still finite, and its value.
  function domainEdge(a, fa, b) {
    for (let k = 0; k < 40; k++) {
      const m = (a + b) / 2;
      const fm = evaluate(m);
      if (Number.isFinite(fm)) [a, fa] = [m, fm];
      else b = m;
    }
    return [a, fa];
  }

  // Whether f runs off toward ±infinity at a domain edge e, approached from side s (-1 from
  // the left, 1 from the right): 1 if it heads up, -1 if down, 0 if it settles (sqrt(x) at
  // 0). Slow ones like ln(x) are still only about -30 at the edge, so they're caught by their
  // steps not shrinking as the edge gets closer.
  function divergence(e, s) {
    const span = Math.abs(x1 - x0);
    const [f1, f2, f3] = [1e-6, 1e-9, 1e-12].map((d) => evaluate(e + s * d * span));
    const d1 = f2 - f1;
    const d2 = f3 - f2;
    if (!Number.isFinite(d1) || !Number.isFinite(d2) || !d1 || Math.sign(d1) !== Math.sign(d2)) return 0;
    return Math.abs(d2) >= 0.5 * Math.abs(d1) ? Math.sign(d2) : 0;
  }

  // Just past the top (dir 1) or bottom (dir -1) of the graph, or null if py is already there.
  function pastEdge(py, dir) {
    const target = dir > 0 ? plot.top - 2 * TRACE_TOLERANCE : plot.bottom + 2 * TRACE_TOLERANCE;
    return (dir > 0 ? py <= target : py >= target) ? null : target.toFixed(1);
  }

  function segment(a, fa, b, fb, depth) {
    const finiteA = Number.isFinite(fa);
    const finiteB = Number.isFinite(fb);
    if (!finiteA && !finiteB) {
      open = false;
      return;
    }
    if (!finiteA || !finiteB) {
      if (finiteA) {
        // The curve ends at e: draw up to it, then on off the graph if it's an asymptote.
        const [e, fe] = domainEdge(a, fa, b);
        if (e > a) segment(a, fa, e, fe, depth);
        const dir = divergence(e, -1);
        const target = dir && pastEdge(toPy(fe), dir);
        if (target) {
          if (!open) parts.push(`M${point(e, fe)}`);
          parts.push(`L${toPx(e).toFixed(1)} ${target}`);
        }
      } else {
        // The curve starts at e: come in from off the graph if it's an asymptote.
        const [e, fe] = domainEdge(b, fb, a);
        open = false;
        const dir = divergence(e, 1);
        const target = dir && pastEdge(toPy(fe), dir);
        if (target) {
          parts.push(`M${toPx(e).toFixed(1)} ${target}`, `L${point(e, fe)}`);
          open = true;
        }
        if (e < b) segment(e, fe, b, fb, depth);
        return;
      }
      open = false;
      return;
    }

    const pa = toPy(fa);
    const pb = toPy(fb);
    const sa = side(pa);
    if (sa !== 0 && sa === side(pb)) {
      open = false; // both above or both below the graph
      return;
    }
    const jump = Math.abs(pb - pa);
    if (jump <= TRACE_TOLERANCE || ((depth === 0 || budget <= 0) && jump <= TRACE_CONNECT)) {
      lineTo(a, fa, b, fb);
      return;
    }
    if (depth === 0 || budget <= 0) {
      open = false; // a jump that doesn't shrink: don't connect across it
      return;
    }
    const m = (a + b) / 2;
    const fm = evaluate(m);
    segment(a, fa, m, fm, depth - 1);
    segment(m, fm, b, fb, depth - 1);
  }

  const steps = Math.max(2, Math.ceil(Math.abs(toPx(x1) - toPx(x0))));
  let prevX = x0;
  let prevY = evaluate(x0);
  for (let k = 1; k <= steps; k++) {
    const x = k === steps ? x1 : x0 + ((x1 - x0) * k) / steps;
    const y = evaluate(x);
    segment(prevX, prevY, x, y, TRACE_DEPTH);
    prevX = x;
    prevY = y;
  }
  return parts.join("");
}

// ---- Drawing ----
// Line and legend colors, one per function in order (repeating after the last).
const GRAPH_COLORS = [
  { line: "stroke-indigo-500 dark:stroke-indigo-400", swatch: "bg-indigo-500 dark:bg-indigo-400" },
  { line: "stroke-rose-500 dark:stroke-rose-400", swatch: "bg-rose-500 dark:bg-rose-400" },
  { line: "stroke-emerald-600 dark:stroke-emerald-400", swatch: "bg-emerald-600 dark:bg-emerald-400" },
  { line: "stroke-amber-500 dark:stroke-amber-400", swatch: "bg-amber-500 dark:bg-amber-400" },
  { line: "stroke-sky-500 dark:stroke-sky-400", swatch: "bg-sky-500 dark:bg-sky-400" },
  { line: "stroke-fuchsia-500 dark:stroke-fuchsia-400", swatch: "bg-fuchsia-500 dark:bg-fuchsia-400" },
];
const SVG_NS = "http://www.w3.org/2000/svg";
const TICK_FONT = 11; // px, matching .graph-tick in input.css
let clipCount = 0;

function svgEl(tag, attrs, className) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  if (className) el.setAttribute("class", className);
  return el;
}

// Each function compiled once per spec: [{ f, error, lo, hi, color, label, fn }].
const compiledGraphs = new WeakMap();

function compileGraph(spec) {
  if (compiledGraphs.has(spec)) return compiledGraphs.get(spec);
  const [xLo, xHi] = spec.x ?? [-10, 10];
  const curves = spec.functions.map((fn, n) => {
    const curve = {
      fn: fn.fn,
      label: fn.label,
      color: GRAPH_COLORS[n % GRAPH_COLORS.length],
      lo: Math.max(xLo, fn.domain?.[0] ?? -Infinity),
      hi: Math.min(xHi, fn.domain?.[1] ?? Infinity),
    };
    try {
      curve.f = parseExpression(fn.fn);
    } catch (e) {
      curve.error = e.message;
    }
    return curve;
  });
  const working = curves.filter((c) => c.f && c.lo < c.hi);
  const compiled = {
    curves,
    x: [xLo, xHi],
    y: spec.y ?? autoYRange(working, [xLo, xHi]),
    piTicks: Boolean(spec.pi_ticks),
  };
  compiledGraphs.set(spec, compiled);
  return compiled;
}

function drawGraph(el, spec, width) {
  const graph = compileGraph(spec);
  const [xLo, xHi] = graph.x;
  const [yLo, yHi] = graph.y;
  const height = Math.round(Math.min(340, Math.max(150, width * 0.62)));

  const yTicksWanted = Math.max(3, Math.round(height / 40));
  const yStep = niceStep(yHi - yLo, yTicksWanted);
  const yTicks = ticksBetween(yLo, yHi, yStep).map((v) => ({ value: v, label: formatTick(v, yStep) }));
  const labelWidth = Math.max(...yTicks.map((t) => t.label.length), 1) * TICK_FONT * 0.62;
  const plot = { left: Math.ceil(labelWidth + 8), right: width - 8, top: 8, bottom: height - TICK_FONT - 10 };

  const xTicksWanted = Math.max(3, Math.round((plot.right - plot.left) / 70));
  let xTicks;
  if (graph.piTicks) {
    xTicks = piTicks(xLo, xHi, xTicksWanted);
  } else {
    const xStep = niceStep(xHi - xLo, xTicksWanted);
    xTicks = ticksBetween(xLo, xHi, xStep).map((v) => ({ value: v, label: formatTick(v, xStep) }));
  }

  const toPx = (x) => plot.left + ((x - xLo) / (xHi - xLo)) * (plot.right - plot.left);
  const toPy = (y) => plot.bottom - ((y - yLo) / (yHi - yLo)) * (plot.bottom - plot.top);

  const names = graph.curves.map((c) => c.label || c.fn).join(", ");
  const svg = svgEl("svg", { width, height, viewBox: `0 0 ${width} ${height}`, role: "img", "aria-label": `Graph of ${names}` });
  const clipId = `graph-clip-${++clipCount}`;
  const clip = svgEl("clipPath", { id: clipId });
  clip.append(svgEl("rect", { x: plot.left, y: plot.top, width: plot.right - plot.left, height: plot.bottom - plot.top }));
  svg.append(clip);

  for (const t of xTicks) {
    const px = toPx(t.value).toFixed(1);
    svg.append(svgEl("line", { x1: px, x2: px, y1: plot.top, y2: plot.bottom }, "graph-grid"));
    const label = svgEl("text", { x: px, y: plot.bottom + TICK_FONT + 5, "text-anchor": "middle" }, "graph-tick");
    label.textContent = t.label;
    svg.append(label);
  }
  for (const t of yTicks) {
    const py = toPy(t.value).toFixed(1);
    svg.append(svgEl("line", { x1: plot.left, x2: plot.right, y1: py, y2: py }, "graph-grid"));
    const label = svgEl("text", { x: plot.left - 5, y: py, "text-anchor": "end", "dominant-baseline": "middle" }, "graph-tick");
    label.textContent = t.label;
    svg.append(label);
  }
  // The axes, where they're in view.
  if (xLo <= 0 && xHi >= 0) {
    const px = toPx(0).toFixed(1);
    svg.append(svgEl("line", { x1: px, x2: px, y1: plot.top, y2: plot.bottom }, "graph-axis"));
  }
  if (yLo <= 0 && yHi >= 0) {
    const py = toPy(0).toFixed(1);
    svg.append(svgEl("line", { x1: plot.left, x2: plot.right, y1: py, y2: py }, "graph-axis"));
  }
  svg.append(svgEl("rect", { x: plot.left, y: plot.top, width: plot.right - plot.left, height: plot.bottom - plot.top }, "graph-frame"));

  const lines = svgEl("g", { "clip-path": `url(#${clipId})` });
  for (const c of graph.curves) {
    if (!c.f || c.lo >= c.hi) continue;
    const d = traceCurve(c.f, c.lo, c.hi, toPx, toPy, plot);
    if (d) lines.append(svgEl("path", { d }, `graph-line ${c.color.line}`));
  }
  svg.append(lines);

  const children = [svg];
  const labeled = graph.curves.filter((c) => c.label);
  if (labeled.length) {
    const legend = document.createElement("div");
    legend.className = "graph-legend";
    for (const c of labeled) {
      const item = document.createElement("span");
      item.className = "graph-legend-item";
      const swatch = document.createElement("span");
      swatch.className = `graph-swatch ${c.color.swatch}`;
      const text = document.createElement("span");
      setRichText(text, c.label);
      item.append(swatch, text);
      legend.append(item);
    }
    children.push(legend);
  }
  for (const c of graph.curves.filter((c) => c.error)) {
    const error = document.createElement("p");
    error.className = "graph-error";
    error.textContent = `Couldn't graph "${c.fn}": ${c.error}`;
    children.push(error);
  }
  el.replaceChildren(...children);
}

// Graphs are drawn at the size of their container, and redrawn when it changes size.
const graphSpecs = new WeakMap();   // container -> spec
const graphWidths = new WeakMap();  // container -> width it was last drawn at
const graphResizer = new ResizeObserver((entries) => {
  for (const { target } of entries) {
    if (!target.isConnected) {
      graphResizer.unobserve(target);
      continue;
    }
    redrawGraph(target);
  }
});

function redrawGraph(el) {
  const spec = graphSpecs.get(el);
  const width = Math.floor(el.clientWidth);
  if (!spec || !width || graphWidths.get(el) === width) return;
  graphWidths.set(el, width);
  drawGraph(el, spec, width);
}

// Draw `spec` (a graph from app.py) into the element `el`, filling its width.
function renderGraph(el, spec) {
  if (graphSpecs.get(el) === spec) return;
  graphSpecs.set(el, spec);
  graphWidths.delete(el);
  graphResizer.observe(el);
  if (el.isConnected) redrawGraph(el);
}

function clearGraph(el) {
  graphResizer.unobserve(el);
  graphSpecs.delete(el);
  graphWidths.delete(el);
  el.replaceChildren();
}
