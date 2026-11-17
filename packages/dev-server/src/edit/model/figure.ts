// The `set` op on a big-number slide's figure (`stat.N.figure`). `BigStatSlide`
// draws each stat's number with a counting animation, so the figure is typed in a
// field: what the person types is what the slide shows afterwards. One number (with
// an optional sign and decimals) between text without digits counts up as `value`
// with `prefix`, `suffix` and `decimals`; anything else (`24/7`, `1,200`, a word)
// becomes a string `value` that shows as typed. The stat comes from the slide's own
// file (its `stats` prop read only as plain data); the change is one splice inside
// that stat object, read back to check it shows what was typed. Pure and
// browser-safe.

import { figureOf, figureText, findStat, FIGURE_WORDS, parseFigure, type FigureRefusal } from "../figure";
import { numberText, quoteOf, quoteString, readLiteral, type LitEntry } from "../literal-value";
import { minimalSplice } from "../splice";
import { finish, refuse, type OpPlanned, type OpRefusal } from "./result";

const KEYS = ["value", "prefix", "suffix", "decimals"] as const;

const REFUSED: Record<FigureRefusal, OpRefusal> = { "no-layout": "unknown", "unknown-part": "unknown", "not-literal": "code", invalid: "invalid", "cannot-write": "code" };
const no = (why: FigureRefusal): OpPlanned => refuse(REFUSED[why], FIGURE_WORDS[why]);

/** The figure path of a stat (`stat.2.figure`), or null. */
export const FIGURE_PATH = /^(stat\.(?:0|[1-9]\d?))\.figure$/;

const GAP = /^\s*,\s*$/;

/** One key of the object at the start of `text` set to `lit` (source text), or
 *  removed (null). New keys go after the key before them in value, prefix, suffix,
 *  decimals, in the object's own separator. Null when it cannot be written cleanly. */
function setKey(text: string, key: (typeof KEYS)[number], lit: string | null): string | null {
  const o = readLiteral(text, 0);
  if (!o || o.kind !== "object") return null;
  const i = o.entries.findIndex((e) => e.key === key);
  if (lit === null) {
    if (i < 0) return text;
    const e = o.entries[i]!;
    const next = o.entries[i + 1];
    const prev = o.entries[i - 1];
    // Only a comma and spaces between the keys: a comment there is not removed with it.
    if (next) return GAP.test(text.slice(e.value.to, next.keyFrom)) ? text.slice(0, e.keyFrom) + text.slice(next.keyFrom) : null;
    if (prev) return GAP.test(text.slice(prev.value.to, e.keyFrom)) ? text.slice(0, prev.value.to) + text.slice(e.value.to) : null;
    return null;
  }
  if (i >= 0) {
    const e = o.entries[i]!;
    return text.slice(0, e.value.from) + lit + text.slice(e.value.to);
  }
  let after: LitEntry | undefined;
  for (const k of KEYS.slice(0, KEYS.indexOf(key)).reverse()) {
    after = o.entries.find((e) => e.key === k);
    if (after) break;
  }
  if (!after) return null;
  const at = o.entries.indexOf(after);
  const next = o.entries[at + 1];
  const prev = o.entries[at - 1];
  const style = next ? text.slice(after.value.to, next.keyFrom) : prev ? text.slice(prev.value.to, after.keyFrom) : ", ";
  const sep = GAP.test(style) ? style : ", ";
  return text.slice(0, after.value.to) + sep + `${key}: ${lit}` + text.slice(after.value.to);
}

/** Plan a typed figure for `stat.N.figure`: one splice inside its stat object, none
 *  when the slide shows that text already. */
export function planFigureSet(file: string, src: string, path: string, typed: unknown): OpPlanned {
  const m = typeof path === "string" ? FIGURE_PATH.exec(path) : null;
  if (!m) return no("unknown-part");
  const name = m[1]!;
  const next = parseFigure(typed);
  if (!next) return no("invalid");
  const f = findStat(file, src, name);
  if ("ok" in f) return no(f.why);
  const { obj, figure } = f;
  const shown = figureText(next);
  if (shown === figureText(figure)) return { ok: true, splices: [], selection: { path: name } };
  const quote = quoteOf(obj);
  const before = src.slice(obj.from, obj.to);
  let text: string | null = before;
  const value = typeof next.value === "number" ? numberText(next.value) : quoteString(next.value, quote);
  if (value === null) return no("invalid");
  text = setKey(text, "value", value);
  const str = (s: string) => (s ? quoteString(s, quote) : null);
  if (text !== null) text = setKey(text, "prefix", str(next.prefix));
  if (text !== null) text = setKey(text, "suffix", str(next.suffix));
  // A string shows as it is: its decimals stay as they were.
  if (text !== null && typeof next.value === "number") text = setKey(text, "decimals", next.decimals ? String(next.decimals) : null);
  if (text === null) return no("cannot-write");
  // What is written must show what was typed: read it back.
  const back = readLiteral(text, 0);
  const got = back && back.kind === "object" ? figureOf(back) : null;
  if (!got || figureText(got) !== shown || typeof got.value !== typeof next.value) return no("cannot-write");
  const splice = minimalSplice(obj.from, before, text);
  return finish(src, splice ? [splice] : [], { path: name });
}

