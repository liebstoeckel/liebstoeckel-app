// The figure of a big-number slide, as typed by hand. `BigStatSlide` draws each
// stat's number with a counting animation, so the number on the stage is never the
// text in the file and cannot be typed into. Instead the editor shows the figure as
// the file states it (prefix, value with its decimals, suffix) in a small field,
// and what the person types there is what the slide shows afterwards: one number
// (with an optional sign and decimals) between text that holds no digits counts up
// as `value` with `prefix`, `suffix` and `decimals`; anything else (`24/7`, `1,200`,
// a word) becomes a string `value` that shows as typed. Here: what a typed figure
// means, and the stat a part name means in the slide's own file (its `stats` prop
// read only as plain data; code, a spread or a computed value is refused). The
// change itself is the `set` op on `stat.N.figure`. Pure and browser-safe.

import { readLiteral, type Lit, type LitEntry } from "./literal-value";
import { layoutElement } from "./rich";
import { attrOf } from "./jsx-scan";

/** The longest figure typed by hand. */
export const MAX_FIGURE = 40;
/** The most decimals a counted figure takes by hand. */
export const MAX_DECIMALS = 6;

/** A figure as the layout takes it: `value` (a number counts up, a string shows as
 *  it is) between `prefix` and `suffix`, a number with `decimals` places. */
export interface Figure {
  value: number | string;
  prefix: string;
  suffix: string;
  decimals: number;
}

export type FigureRefusal = "no-layout" | "unknown-part" | "not-literal" | "invalid" | "cannot-write";

/** Why a figure cannot be changed by hand, in words. */
export const FIGURE_WORDS: Record<FigureRefusal, string> = {
  "no-layout": "This figure changed since the slide was shown. Click it again in a moment.",
  "unknown-part": "This figure changed since the slide was shown. Click it again in a moment.",
  "not-literal": "This figure is set in code. Ask the assistant to change it.",
  invalid: `Type the figure as it should show: one line, at most ${MAX_FIGURE} characters.`,
  "cannot-write": "This figure is written in a way that cannot be changed by hand. Ask the assistant to change it.",
};

/** The text a figure shows once its count has finished. */
export function figureText(f: Figure): string {
  return f.prefix + (typeof f.value === "number" ? f.value.toFixed(f.decimals) : f.value) + f.suffix;
}

/** Characters a figure never takes: line breaks, control characters, and the
 *  direction overrides that would make the field show something else than the slide. */
const UNSAFE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/;

/** Whether a page or a bar may send this as a figure (checked again when planned). */
export function figureTextOk(typed: unknown): boolean {
  return typeof typed === "string" && typed.length <= MAX_FIGURE && !UNSAFE.test(typed);
}

const COUNTED = /^(\D*?)(-?)(\d+)(?:\.(\d+))?(\D*)$/;

/** What a typed figure means, so that the slide shows exactly what was typed: one
 *  number between text without digits counts up; anything else shows as typed.
 *  Null when it is empty, too long or not one line. */
export function parseFigure(typed: unknown): Figure | null {
  if (typeof typed !== "string" || !figureTextOk(typed)) return null;
  const t = typed.replace(/ /g, " ").trim();
  if (!t) return null;
  const m = COUNTED.exec(t);
  if (m) {
    const digits = `${m[2]}${m[3]}${m[4] !== undefined ? `.${m[4]}` : ""}`;
    const decimals = m[4]?.length ?? 0;
    const n = Number(digits);
    // Only when the count ends on the very digits typed (no leading zeros, no -0,
    // nothing toFixed would write another way).
    if (decimals <= MAX_DECIMALS && Number.isFinite(n) && !Object.is(n, -0) && n.toFixed(decimals) === digits) return { value: n, prefix: m[1]!, suffix: m[5]!, decimals };
  }
  return { value: t, prefix: "", suffix: "", decimals: 0 };
}

const STAT = /^stat\.(0|[1-9]\d?)$/;
type Found = { obj: Extract<Lit, { kind: "object" }>; figure: Figure };

/** The stat object a part name (`stat.2`) means in the slide's file, and its figure. */
export function findStat(file: string, src: string, name: unknown): Found | { ok: false; why: FigureRefusal } {
  const found = layoutElement(file, src);
  if (!found || found.layout !== "BigStatSlide") return { ok: false, why: "no-layout" };
  const m = typeof name === "string" ? STAT.exec(name) : null;
  if (!m) return { ok: false, why: "unknown-part" };
  const el = found.el;
  // A spread could set the stats itself; a second `stats` would win over the first.
  if (el.attrs.some((a) => a.name === null) || el.attrs.filter((a) => a.name === "stats").length !== 1) return { ok: false, why: "not-literal" };
  const a = attrOf(el, "stats");
  if (!a?.value || src[a.value.from] !== "{") return { ok: false, why: "not-literal" };
  const lit = readLiteral(src, a.value.from + 1, a.value.to - 1);
  if (!lit || lit.kind !== "array") return { ok: false, why: "not-literal" };
  const index = Number(m[1]);
  // The layout shows the first four.
  if (index >= Math.min(4, lit.items.length)) return { ok: false, why: "unknown-part" };
  const obj = lit.items[index]!;
  if (obj.kind !== "object") return { ok: false, why: "not-literal" };
  const figure = figureOf(obj);
  return figure ? { obj, figure } : { ok: false, why: "not-literal" };
}

const entryOf = (obj: Extract<Lit, { kind: "object" }>, key: string): LitEntry | undefined => obj.entries.find((e) => e.key === key);

/** The figure a stat object states, or null when a key holds something the layout
 *  would not read as written (a `prefix` that is no string, odd decimals). */
export function figureOf(obj: Extract<Lit, { kind: "object" }>): Figure | null {
  const v = entryOf(obj, "value")?.value;
  if (!v || (v.kind !== "number" && v.kind !== "string")) return null;
  const str = (key: string): string | null => {
    const e = entryOf(obj, key)?.value;
    return e === undefined ? "" : e.kind === "string" ? e.value : null;
  };
  const prefix = str("prefix");
  const suffix = str("suffix");
  const d = entryOf(obj, "decimals")?.value;
  const decimals = d === undefined ? 0 : d.kind === "number" && Number.isInteger(d.value) && d.value >= 0 && d.value <= 20 ? d.value : null;
  if (prefix === null || suffix === null || decimals === null) return null;
  return { value: v.value, prefix, suffix, decimals };
}

/** The figure of part `name` (`stat.0`) as the slide's file states it. */
export function statFigure(file: string, src: string, name: unknown): { ok: true; figure: Figure; text: string } | { ok: false; why: FigureRefusal } {
  const f = findStat(file, src, name);
  if ("ok" in f) return f;
  return { ok: true, figure: f.figure, text: figureText(f.figure) };
}

/** What a typed figure will do on the slide, in words for the field's live line,
 *  and whether it can be saved. */
export function figureHint(typed: string): { ok: boolean; words: string } {
  if (!typed.trim()) return { ok: false, words: "Type the figure as it should show, like 45% or 24/7." };
  const f = parseFigure(typed);
  if (!f) return { ok: false, words: FIGURE_WORDS.invalid };
  if (typeof f.value === "number") return { ok: true, words: `Counts up to ${figureText(f)} when the slide opens.` };
  const t = f.value as string;
  if (/\d,\d/.test(t)) return { ok: true, words: "Shows as typed, without counting up. To count up, write the number without a comma, like 1200 or 4.5." };
  if (/\d\D+\d/.test(t)) return { ok: true, words: "Shows as typed, without counting up: it holds more than one number." };
  return { ok: true, words: "Shows as typed, without counting up." };
}
