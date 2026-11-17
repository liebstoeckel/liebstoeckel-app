// Pictures changed by hand: what one shows in words, how it fills its frame, the
// point a crop keeps, and the file it imports. On a layout slide these are `set` ops
// on the layout's image place (`image.alt`, `image.fit`, `image.focus`,
// `image.src`); a picture an MDX or code slide shows with `<Image>` (named by its
// size on the stage) takes the same changes on its own props. Where the picture is
// and what it says now come from the slide's file; a description is capped and one
// line, fit and focus come from closed forms, and a new file must be a picture of
// the deck, never a path out of it. Pure and browser-safe.

import { specFor } from "../components";
import { attrString, attrText, focusText, IMAGE_SPEC, IMAGE_WORDS, imageImports, locatePicture, MAX_ALT, srcBinding, stateOf, type ObjEntry, type PictureChange, type PictureTarget } from "../image";
import type { JsxElement } from "../jsx-scan";
import { attrOf } from "../jsx-scan";
import { quoteString } from "../literal-value";
import type { RefusalCode } from "../plan";
import { orderedSplices, splicesFit, type Splice } from "../splice";
import { OP_WORDS, refuse, type OpPlanned, type OpRefusal } from "./result";

/** A literal value set on a path: a big-number figure as typed (`stat.N.figure`), or
 *  a layout picture's description, fit, focus or file (`image.alt`, `image.fit`,
 *  `image.focus` as `{ x, y }` in percent, `image.src` as a deck path). */
export type SetOp = { op: "set"; path: string; value: unknown };

/** The paths of a layout picture's settings. */
export const PICTURE_PATH = /^image\.(alt|fit|focus|src)$/;

const CODE: Record<RefusalCode, OpRefusal> = { stale: "unknown", "not-on-slide": "unknown", "from-code": "code", ambiguous: "invalid", "no-marks": "invalid", invalid: "invalid", "too-much": "invalid" };
const no = (code: RefusalCode, words: string): OpPlanned => refuse(CODE[code], words);

/** The splice that sets a string prop of an element, as a JSX attribute. */
function setElementString(src: string, el: JsxElement, name: string, value: string): Splice {
  const a = attrOf(el, name);
  const text = attrString(value);
  if (a?.value) return { from: a.value.from, to: a.value.to, expect: src.slice(a.value.from, a.value.to), insert: text };
  if (a) return { from: a.from, to: a.to, expect: src.slice(a.from, a.to), insert: `${name}=${text}` };
  // After the last attribute (or the name), on its line.
  const last = el.attrs[el.attrs.length - 1];
  const at = last ? last.to : el.nameTo;
  return { from: at, to: at, expect: "", insert: ` ${name}=${text}` };
}

/** The splice that sets a string entry of a layout's image object. */
function setObjectString(src: string, obj: { open: number; close: number; entries: ObjEntry[] }, key: string, value: string): Splice {
  const e = obj.entries.find((x) => x.key === key);
  const text = quoteString(value);
  if (e) return { from: e.value.from, to: e.value.to, expect: src.slice(e.value.from, e.value.to), insert: text };
  const last = obj.entries[obj.entries.length - 1];
  if (!last) return { from: obj.open + 1, to: obj.close, expect: src.slice(obj.open + 1, obj.close), insert: ` ${key}: ${text} ` };
  // After the last entry: a trailing comma stays where it was.
  const between = src.slice(last.to, obj.close);
  const comma = between.indexOf(",");
  if (comma >= 0) {
    const at = last.to + comma + 1;
    const multiline = between.includes("\n");
    const indent = multiline ? /^[ \t]*/.exec(src.slice(src.lastIndexOf("\n", last.from - 1) + 1))![0] : "";
    return { from: at, to: at, expect: "", insert: multiline ? `\n${indent}${key}: ${text},` : ` ${key}: ${text},` };
  }
  return { from: last.to, to: last.to, expect: "", insert: `, ${key}: ${text}` };
}

/** Plan a change to the picture a target names in a slide file. */
export function planPictureChange(file: string, src: string, target: PictureTarget, change: PictureChange): OpPlanned {
  if (!change || typeof change !== "object") return no("invalid", OP_WORDS.invalid);
  const l = locatePicture(file, src, target);
  if ("ok" in l) return no(l.refusal.code, l.refusal.words);
  const state = stateOf(l);
  const splices: Splice[] = [];
  const set = (key: string, value: string) => {
    splices.push(l.form === "element" ? setElementString(src, l.el, key, value) : setObjectString(src, l.obj!, key, value));
  };
  switch (change.kind) {
    case "alt": {
      if (typeof change.alt !== "string") return no("invalid", IMAGE_WORDS.invalid);
      const alt = change.alt.replace(/\s+/g, " ").trim();
      if (alt.length > MAX_ALT) return no("invalid", `A description takes up to ${MAX_ALT} characters.`);
      if (state.alt === alt) return { ok: true, splices: [], selection: null };
      // Only a description the file states as a string (or none) is rewritten.
      if (state.alt === null && (l.form === "element" ? attrText(src, l.el, "alt") === null : l.obj!.entries.some((e) => e.key === "alt"))) return no("from-code", IMAGE_WORDS.code);
      set("alt", alt);
      break;
    }
    case "fit": {
      if (!state.fits) return no("invalid", IMAGE_WORDS.plain);
      if (change.fit !== "cover" && change.fit !== "contain") return no("invalid", IMAGE_WORDS.invalid);
      if (state.fit === change.fit) return { ok: true, splices: [], selection: null };
      set("fit", change.fit);
      break;
    }
    case "focus": {
      if (!state.fits) return no("invalid", IMAGE_WORDS.plain);
      if (state.fit === "contain") return no("invalid", IMAGE_WORDS.focus);
      const text = focusText(change.x, change.y);
      if (state.focus === text) return { ok: true, splices: [], selection: null };
      set("focus", text);
      break;
    }
    case "path": {
      const binding = srcBinding(l);
      const imp = binding ? imageImports(l.file, src).find((i) => i.local === binding) : undefined;
      if (!imp) return no("from-code", IMAGE_WORDS.notOurs);
      if (!IMAGE_SPEC.test(change.to) || change.to.includes("..") || change.to.startsWith("/")) return no("invalid", IMAGE_WORDS.invalid);
      if (imp.path === change.to) return { ok: true, splices: [], selection: null };
      splices.push({ from: imp.specFrom, to: imp.specTo, expect: src.slice(imp.specFrom, imp.specTo), insert: JSON.stringify(specFor(l.file, change.to)) });
      break;
    }
    default:
      return no("invalid", IMAGE_WORDS.invalid);
  }
  const sorted = orderedSplices(splices);
  if (!sorted || !splicesFit(src, sorted)) return no("stale", IMAGE_WORDS.stale);
  return { ok: true, splices: sorted, selection: null };
}


/** A change to a layout's picture as the `set` op on its setting. */
export function pictureSetOp(c: PictureChange): SetOp {
  if (c.kind === "alt") return { op: "set", path: "image.alt", value: c.alt };
  if (c.kind === "fit") return { op: "set", path: "image.fit", value: c.fit };
  if (c.kind === "focus") return { op: "set", path: "image.focus", value: { x: c.x, y: c.y } };
  return { op: "set", path: "image.src", value: c.to };
}

/** Plan a `set` op on a layout picture's settings. */
export function planPictureSet(file: string, src: string, path: string, value: unknown): OpPlanned {
  const m = typeof path === "string" ? PICTURE_PATH.exec(path) : null;
  if (!m) return refuse("unknown", OP_WORDS.unknown);
  let change: PictureChange;
  const key = m[1];
  if (key === "alt") {
    if (typeof value !== "string") return refuse("invalid", IMAGE_WORDS.invalid);
    change = { kind: "alt", alt: value };
  } else if (key === "fit") {
    if (value !== "cover" && value !== "contain") return refuse("invalid", IMAGE_WORDS.invalid);
    change = { kind: "fit", fit: value };
  } else if (key === "focus") {
    const v = value as { x?: unknown; y?: unknown } | null;
    if (!v || typeof v !== "object" || typeof v.x !== "number" || typeof v.y !== "number" || !Number.isFinite(v.x) || !Number.isFinite(v.y)) return refuse("invalid", IMAGE_WORDS.invalid);
    change = { kind: "focus", x: v.x, y: v.y };
  } else {
    if (typeof value !== "string" || value.length > 300) return refuse("invalid", IMAGE_WORDS.invalid);
    change = { kind: "path", to: value };
  }
  return planPictureChange(file, src, { kind: "part", part: "image" }, change);
}
