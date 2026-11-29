// The `override` op: a whole part of a layout slide moved, sized, styled, hidden,
// shown or reset. The layouts of @liebstoeckel/components take a `parts` prop of
// per-part overrides keyed by the part names each layout documents (`title`,
// `bullets.2`, `stat.1.label`). The path is checked against the layout's names and
// the file's own array lengths (`bullets.3` only with four bullets); the `parts`
// literal is read only when it is plain data (code or a spread is refused) and
// written back whole with the change. The first change adds the prop; taking the
// last override away removes it. Offsets and sizes are whole canvas pixels, clamped
// to the slide; tones, sizes and alignments come from closed sets. Pure and
// browser-safe.

import { LAYOUT_SCHEMA, layoutLists, partHidden, partZ, stepOf, TEXT_SIZES, TEXT_TONES, type PartOverride } from "@liebstoeckel/components/markup";
import { stepMarks, TEXT_WORDS } from "./text";
import { attrOf, type JsxElement } from "../jsx-scan";
import { findPart, type PartRefusal } from "../parts";
import type { Splice } from "../splice";
import { finish, refuse, type OpPlanned, type OpRefusal } from "./result";
import type { FreeBox } from "./free";

/** A change to a whole part. Offsets and sizes in canvas pixels, whole numbers. */
export type OverridePatch =
  | { kind: "move"; dx: number; dy: number; w?: number; h?: number }
  /** `size: null` takes the part's size off, its steps too. */
  | { kind: "style"; tone?: string | null; size?: string | null; align?: string | null; bold?: boolean; italic?: boolean }
  /** One step larger (1) or smaller (-1), from the step the file states; a fixed size
   *  is turned into steps from `own`, the part's size without a size by hand as the
   *  page showed it (it only picks which step of the closed set is written). */
  | { kind: "step"; by: 1 | -1; own?: number }
  | { kind: "hide"; hidden: boolean }
  /** A moved part's place in the order of the layout's parts: in front of them (1),
   *  behind them (-1), or none (null). */
  | { kind: "order"; z: 1 | -1 | null }
  | { kind: "reset" }
  /** The whole override at once, as a pasted or duplicated item brings its own: every
   *  field through the same checks as above (whole numbers clamped to the slide, closed
   *  sets), text styles only on a part that has text. Planned by the editor only (no
   *  message reads it). */
  | { kind: "put"; value: PartOverride };

export type OverrideOp = { op: "override"; path: string; patch: OverridePatch };

/** What the editor's bar asks of a selected part: an override, or a big-number
 *  slide's figure typed in its field. */
export type PartChange =
  | OverridePatch
  | { kind: "figure"; text: string }
  /** Take the part out of the layout and place it freely where it shows (`box`: where
   *  the page showed it, in canvas pixels). */
  | { kind: "free"; box: FreeBox }
  /** Put a text box or picture taken out of the layout back into it. */
  | { kind: "putBack" };

/** Why a part's override cannot be changed, in words. */
export const OVERRIDE_WORDS = {
  code: "This part is set in code, so it cannot be changed by hand. Ask the assistant to change it.",
  gone: "This part changed since the slide was shown. Click it again in a moment.",
  notText: "Colours and sizes go on its words: click a text inside it.",
  invalid: "This part cannot be moved by hand. Ask the assistant.",
} as const;

const REFUSED: Record<PartRefusal, [OpRefusal, string]> = {
  "no-layout": ["not-layout", OVERRIDE_WORDS.gone],
  "unknown-part": ["unknown", OVERRIDE_WORDS.gone],
  "not-literal": ["code", OVERRIDE_WORDS.code],
  "not-text": ["invalid", OVERRIDE_WORDS.notText],
  invalid: ["invalid", OVERRIDE_WORDS.invalid],
};
const no = (why: PartRefusal): OpPlanned => refuse(REFUSED[why][0], REFUSED[why][1]);

/** Why a part cannot be one step larger or smaller, in words. */
export const STEP_WORDS = {
  largest: "This is as large as a size by hand goes here (8 steps up).",
  smallest: "This is as small as a size by hand goes here (4 steps down).",
} as const;

const CANVAS_W = 1280;
const CANVAS_H = 720;
const MIN = 8;
const ALIGNS = ["start", "center", "end"] as const;

const whole = (n: unknown, lo: number, hi: number) => (typeof n === "number" && Number.isInteger(n) && n >= lo && n <= hi ? n : null);
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** Plan an override op on a slide's file. */
export function planOverride(file: string, src: string, op: OverrideOp): OpPlanned {
  const name = op.path;
  const change = op.patch;
  if (!change || typeof change !== "object") return no("invalid");
  const f = findPart(file, src, name);
  if ("ok" in f) return no(f.why);
  const { found, info, current } = f;
  const key = name;
  const prev: PartOverride = Object.hasOwn(current, key) ? { ...current[key] } : {};
  const next: PartOverride = { ...prev };
  if (change.kind === "move") {
    const dx = whole(change.dx, -2 * CANVAS_W, 2 * CANVAS_W);
    const dy = whole(change.dy, -2 * CANVAS_W, 2 * CANVAS_W);
    if (dx === null || dy === null) return no("invalid");
    const at = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
    const x = clamp(Math.round(at(prev.x) + dx), -CANVAS_W, CANVAS_W);
    const y = clamp(Math.round(at(prev.y) + dy), -CANVAS_H, CANVAS_H);
    if (x) next.x = x;
    else delete next.x;
    if (y) next.y = y;
    else delete next.y;
    if (change.w !== undefined) {
      const w = whole(change.w, MIN, CANVAS_W);
      if (w === null) return no("invalid");
      next.w = w;
    }
    if (change.h !== undefined) {
      const h = whole(change.h, MIN, CANVAS_H);
      if (h === null) return no("invalid");
      next.h = h;
    }
  } else if (change.kind === "style") {
    if (!info.text) return no("not-text");
    const pick = (v: string | null | undefined, set: readonly string[], k: "tone" | "size" | "align") => {
      if (v === undefined) return true;
      if (v === null) {
        delete next[k];
        return true;
      }
      if (typeof v !== "string" || !set.includes(v)) return false;
      (next as Record<string, unknown>)[k] = v;
      return true;
    };
    if (!pick(change.tone, TEXT_TONES, "tone") || !pick(change.size, TEXT_SIZES, "size") || !pick(change.align, ALIGNS, "align")) return no("invalid");
    if (change.size === null) delete next.step;
    for (const k of ["bold", "italic"] as const) {
      const v = change[k];
      if (v === true) next[k] = true;
      else if (v === false) delete next[k];
      else if (v !== undefined) return no("invalid");
    }
  } else if (change.kind === "step") {
    if (!info.text) return no("not-text");
    if (change.by !== 1 && change.by !== -1) return no("invalid");
    const own = typeof change.own === "number" && Number.isFinite(change.own) && change.own > 0 && change.own <= 10_000 ? change.own : null;
    const m = stepMarks({ ...(typeof prev.size === "string" && (TEXT_SIZES as readonly string[]).includes(prev.size) ? { size: prev.size } : {}), ...(stepOf(prev.step) ? { step: prev.step } : {}) }, change.by, own);
    if (m === "unseen") return refuse("invalid", TEXT_WORDS.unseen);
    if (m === "limit") return refuse("invalid", change.by > 0 ? STEP_WORDS.largest : STEP_WORDS.smallest);
    delete next.size;
    delete next.step;
    if (m.step) next.step = m.step;
  } else if (change.kind === "hide") {
    if (change.hidden === true) next.hidden = true;
    else if (change.hidden === false) delete next.hidden;
    else return no("invalid");
  } else if (change.kind === "order") {
    const why = orderWhy(file, src, name);
    if (why) return refuse("invalid", why);
    if (change.z === null) delete next.z;
    else if (change.z === 1 || change.z === -1) next.z = change.z;
    else return no("invalid");
  } else if (change.kind === "reset") {
    for (const k of Object.keys(next)) delete (next as Record<string, unknown>)[k];
  } else if (change.kind === "put") {
    const v = cleanOverride(change.value, info.text);
    if (!v) return no("invalid");
    for (const k of Object.keys(next)) delete (next as Record<string, unknown>)[k];
    Object.assign(next, v);
  } else return no("invalid");

  const parts: Record<string, PartOverride> = {};
  for (const [k, v] of Object.entries(current)) if (k !== key) parts[k] = v;
  if (Object.keys(next).length) parts[key] = next;
  // In the order the file had them, a new one last.
  const order = [...Object.keys(current).filter((k) => Object.hasOwn(parts, k)), ...(Object.hasOwn(current, key) ? [] : Object.hasOwn(parts, key) ? [key] : [])];
  const ordered: Record<string, PartOverride> = {};
  for (const k of order) ordered[k] = parts[k]!;
  return finish(src, attrSplices(src, found.el, ordered), { path: key });
}

/** An override from outside the file (a pasted item's), as the checks above take it:
 *  whole numbers clamped to the slide, closed tones, sizes and alignments, true flags;
 *  anything else dropped (text styles too, on a part without text). Null when nothing
 *  is left or it is no plain object. */
export function cleanOverride(v: unknown, text = true): PartOverride | null {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  const out: PartOverride = {};
  const int = (n: unknown, lo: number, hi: number) => (typeof n === "number" && Number.isFinite(n) ? clamp(Math.round(n), lo, hi) : null);
  const x = int(o.x, -CANVAS_W, CANVAS_W);
  const y = int(o.y, -CANVAS_H, CANVAS_H);
  const w = int(o.w, MIN, CANVAS_W);
  const h = int(o.h, MIN, CANVAS_H);
  if (x) out.x = x;
  if (y) out.y = y;
  if (w !== null) out.w = w;
  if (h !== null) out.h = h;
  if (text) {
    if (typeof o.tone === "string" && (TEXT_TONES as readonly string[]).includes(o.tone)) out.tone = o.tone as PartOverride["tone"];
    if (typeof o.size === "string" && (TEXT_SIZES as readonly string[]).includes(o.size)) out.size = o.size as PartOverride["size"];
    const step = stepOf(o.step);
    if (step) out.step = step;
    if (typeof o.align === "string" && (ALIGNS as readonly string[]).includes(o.align)) out.align = o.align as PartOverride["align"];
    if (o.bold === true) out.bold = true;
    if (o.italic === true) out.italic = true;
  }
  const z = partZ(o.z);
  if (z !== null) out.z = z;
  const hidden = partHidden(o.hidden);
  if (hidden !== null) out.hidden = hidden;
  return Object.keys(out).length ? out : null;
}

const KEY_ORDER = ["x", "y", "w", "h", "z", "tone", "size", "step", "align", "bold", "italic", "hidden"] as const;

/** Why a part's order among the layout's parts cannot change (null: it can). */
export const ORDER_WORDS = {
  unmoved: "Only a part moved by hand has an order of its own. Drag it where it overlaps, then bring it forward or send it backward.",
  trapped: "This part sits inside a part that was moved by hand, so it stays in that part's order. Order the part around it instead.",
} as const;

/** Why the part `name` of a layout slide cannot be put in front of or behind the
 *  layout's other parts, from the file (null: it can): it has to be moved by hand, and
 *  no part around it may be (a moved part is drawn as a layer of its own, which keeps
 *  the order of what is inside it to itself). */
export function orderWhy(file: string, src: string, name: string): string | null {
  const f = findPart(file, src, name);
  if ("ok" in f) return OVERRIDE_WORDS.gone;
  const own = Object.hasOwn(f.current, name) ? f.current[name]! : {};
  const moved = (o: PartOverride | undefined) => !!o && ["x", "y", "w", "h"].some((k) => typeof (o as Record<string, unknown>)[k] === "number" && (o as Record<string, number>)[k] !== 0);
  if (!moved(own)) return ORDER_WORDS.unmoved;
  for (const around of partsAround(f.found.layout, name)) if (moved(f.current[around])) return ORDER_WORDS.trapped;
  return null;
}

/** The parts of a layout that hold part `name`: the item of a list a piece belongs to
 *  (`stat.1` for `stat.1.label`), the part around a list's items (`list`, `stats`), a
 *  column (`left` for `left.bullets.2`). */
export function partsAround(layout: string, name: string): string[] {
  if (!Object.hasOwn(LAYOUT_SCHEMA, layout)) return [];
  const out = new Set<string>();
  const bits = name.split(".");
  // Every shorter name made of its leading words (`left.bullets.2` for its detail).
  for (let k = 1; k < bits.length; k++) out.add(bits.slice(0, k).join("."));
  for (const l of layoutLists(layout)) {
    if (l.container && (name === l.part || name.startsWith(`${l.part}.`))) out.add(l.container);
  }
  out.delete(name);
  return [...out];
}

/** `{ title: { x: 40, y: -12 }, "bullets.2": { tone: "accent" } }`, or null when empty. */
export function writeParts(parts: Record<string, PartOverride>): string | null {
  const entries = Object.entries(parts).filter(([, o]) => o && Object.keys(o).length);
  if (!entries.length) return null;
  const obj = (o: PartOverride) => {
    const known = KEY_ORDER.filter((k) => o[k] !== undefined).map((k) => `${k}: ${JSON.stringify(o[k])}`);
    // Keys this editor does not know (written by someone else) stay as they were.
    const other = Object.keys(o)
      .filter((k) => !(KEY_ORDER as readonly string[]).includes(k))
      .map((k) => `${/^[A-Za-z_$][\w$]*$/.test(k) ? k : JSON.stringify(k)}: ${JSON.stringify((o as Record<string, unknown>)[k])}`);
    return `{ ${[...known, ...other].join(", ")} }`;
  };
  return `{ ${entries.map(([k, o]) => `${/^[a-z]+$/.test(k) ? k : JSON.stringify(k)}: ${obj(o)}`).join(", ")} }`;
}

/** Where a new attribute after the element's last one goes: on a line of its own,
 *  indented as the last one, when the attributes are written one per line or the last
 *  one runs over several lines (a `layer` list, an object); else after a space. */
function newAttrLead(src: string, el: JsxElement): string {
  const last = el.attrs[el.attrs.length - 1];
  if (!last) return " ";
  const lineStart = src.lastIndexOf("\n", last.from - 1) + 1;
  const own = /^[ \t]*$/.test(src.slice(lineStart, last.from));
  if (!own && !src.slice(last.from, last.to).includes("\n")) return " ";
  const elLine = src.lastIndexOf("\n", el.from - 1) + 1;
  const indent = own ? src.slice(lineStart, last.from) : `${/^[ \t]*/.exec(src.slice(elLine))![0]}  `;
  return `\n${indent}`;
}

/** The splices that write the `parts` prop as `parts`: replaced, added after the
 *  element's last attribute (on a line of its own where the attributes have theirs),
 *  or removed with the white space before it. */
function attrSplices(src: string, el: JsxElement, parts: Record<string, PartOverride>): Splice[] {
  const a = attrOf(el, "parts");
  const text = writeParts(parts);
  if (a) {
    if (text === null) {
      // The attribute and the white space before it go (its line too, when it has one).
      let from = a.from;
      while (from > el.nameTo && /[ \t]/.test(src[from - 1]!)) from--;
      if (src[from - 1] === "\n") {
        let back = from - 1;
        while (back > el.nameTo && /\s/.test(src[back - 1]!)) back--;
        from = back;
      }
      return [{ from, to: a.to, expect: src.slice(from, a.to), insert: "" }];
    }
    const now = `parts={${text}}`;
    return src.slice(a.from, a.to) === now ? [] : [{ from: a.from, to: a.to, expect: src.slice(a.from, a.to), insert: now }];
  }
  if (text === null) return [];
  // A new attribute after the element's last one.
  const at = el.attrs.length ? el.attrs[el.attrs.length - 1]!.to : el.nameTo;
  return [{ from: at, to: at, expect: "", insert: `${newAttrLead(src, el)}parts={${text}}` }];
}

