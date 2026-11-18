// The deck entry as a document: its `slides={[...]}` list read with every item's
// place (`slides.N`), and the changes made to it by hand as ops on that list: an
// item moved, taken out (its import goes when nothing else uses it), skipped or
// shown (`slides.N.skip`), and a new item, either a copy of a slide (its file copied
// next to the original, imported the same way) or a new slide file from a template.
// Printed as checked splices on the entry, so a change touches only the items it
// moves and keeps the entry's formatting, comments and import forms. A slide the
// entry does not name plainly (an inline element, a call, a spread) is not changed
// by hand. Pure and browser-safe.

import { slideArray, type SlideArray, type SlideArrayItem } from "@liebstoeckel/build/slides";
import { orderedSplices, splicesFit, type Splice } from "../splice";
import { copySpec, importOf, newSlideFile, uses, type EntryContext, type FileChange, type SlideAction } from "../entry";
import type { OpRefusal } from "./result";
import type { RailSelection } from "../selection";


/** What a new item of the slide list is: a copy of the slide at an index (its file
 *  next to the original's, the item where the op puts it), or a new slide file next to the slide before it, `text` with
 *  `__NAME__` standing for its component's name. */
export type NewSlide = { copyOf: number } | { file: { suffix: string; hint: string; text: string } };

/** A change to the entry's slide list, named by path (`slides.2`, `slides.2.skip`). */
export type EntryOp =
  | { op: "move"; path: string; to: { list: "slides"; index: number } }
  | { op: "remove"; path: string }
  | { op: "set"; path: string; value: boolean }
  | { op: "insert"; list: "slides"; index: number; value: NewSlide };

export type EntryPlanned =
  | { ok: true; changes: FileChange[]; selection: RailSelection; /** A new slide's file. */ file?: string }
  | { ok: false; code: OpRefusal; words: string };

export const SLIDE_WORDS = {
  code: "This slide is built in code in the deck's entry. The assistant can change it.",
  stale: "The deck changed since this list was shown. Try again in a moment.",
  invalid: "This change cannot be made by hand. Ask the assistant.",
  edge: "This slide cannot move further that way.",
} as const;

const refuse = (code: OpRefusal, words: string): EntryPlanned => ({ ok: false, code, words });
const rail = (i: number): RailSelection => ({ where: "rail", slides: [i] });

const IDENT = /^[A-Za-z_$][\w$]*$/;
const SAFE_FILE = /^[A-Za-z0-9._@-]+(\/[A-Za-z0-9._@-]+)*$/;
const SLIDE = /^slides\.(0|[1-9]\d{0,3})$/;
const SKIP = /^slides\.(0|[1-9]\d{0,3})\.skip$/;

/** A slide action of the rail (its menu, its keys, a drag) as its op. */
export function slideActionOp(a: SlideAction): EntryOp {
  switch (a.kind) {
    case "move":
      return { op: "move", path: `slides.${a.from}`, to: { list: "slides", index: a.to } };
    case "skip":
      return { op: "set", path: `slides.${a.index}.skip`, value: a.skip };
    case "delete":
      return { op: "remove", path: `slides.${a.index}` };
    case "duplicate":
      return { op: "insert", list: "slides", index: a.index + 1, value: { copyOf: a.index } };
    case "paste":
      return { op: "insert", list: "slides", index: a.index + 1, value: { copyOf: a.from } };
  }
}

/** The index a `slides.N` path names, or null. */
export function slideIndexOf(path: unknown): number | null {
  const m = typeof path === "string" ? SLIDE.exec(path) : null;
  return m ? Number(m[1]) : null;
}

/** A slide of the entry as a node of its document. */
export interface EntryNode {
  path: string;
  /** The name the entry lists, or null when it is not a plain name. */
  ident: string | null;
  skip: boolean;
  from: number;
  to: number;
}

/** The entry's slide list as nodes, or null when the entry has no plain list. */
export function readEntry(source: string): EntryNode[] | null {
  const array = slideArray(source);
  return array ? array.items.map((it, i) => ({ path: `slides.${i}`, ident: it.ident, skip: it.skip, from: it.from, to: it.to })) : null;
}

/** A free name for the copy: `<name>Copy`, then `<name>Copy2` and on. */
function copyName(source: string, name: string): string | null {
  for (let n = 1; n < 100; n++) {
    const candidate = `${name}Copy${n === 1 ? "" : n}`;
    if (IDENT.test(candidate) && uses(source, candidate) === 0) return candidate;
  }
  return null;
}

/** A free file name for the copy next to the original: `01-intro-copy.tsx`, `-copy-2`... */
function copyFile(file: string, exists: (f: string) => boolean): string | null {
  const slash = file.lastIndexOf("/");
  const dot = file.lastIndexOf(".");
  if (dot <= slash + 1) return null;
  const stem = file.slice(0, dot);
  const ext = file.slice(dot);
  for (let n = 1; n < 100; n++) {
    const candidate = `${stem}-copy${n === 1 ? "" : `-${n}`}${ext}`;
    if (SAFE_FILE.test(candidate) && !exists(candidate)) return candidate;
  }
  return null;
}

/** A free import name for a new slide: `<hint>`, then `<hint>2` and on. */
function freeName(source: string, hint: string): string | null {
  for (let n = 1; n < 100; n++) {
    const candidate = `${hint}${n === 1 ? "" : n}`;
    if (IDENT.test(candidate) && uses(source, candidate) === 0) return candidate;
  }
  return null;
}

const itemText = (name: string, skip: boolean) => (skip ? `{ slide: ${name}, skip: true }` : name);

/** The text between two items is only a comma and white space. */
const plainGap = (gap: string) => /^\s*,\s*$/.test(gap);

/** The separator to put before an item inserted after items[i]. */
function separator(source: string, array: SlideArray, i: number): string {
  const items = array.items;
  const near = items[i + 1] ? source.slice(items[i]!.to, items[i + 1]!.from) : items[i - 1] ? source.slice(items[i - 1]!.to, items[i]!.from) : null;
  if (near !== null && plainGap(near)) return near;
  const body = source.slice(array.from, array.to);
  if (body.includes("\n")) {
    const ls = source.lastIndexOf("\n", items[i]!.from - 1) + 1;
    return `,\n${/^[ \t]*/.exec(source.slice(ls))![0]}`;
  }
  return ", ";
}

/** The slide an op acts on: a move's, a removal's or a skip's item, or the slide a
 *  new item goes after. */
function opIndex(op: EntryOp): number | null {
  if (!op || typeof op !== "object") return null;
  if (op.op === "insert") {
    if (op.list !== "slides" || !Number.isInteger(op.index) || op.index < 1 || !op.value || typeof op.value !== "object") return null;
    return op.index - 1;
  }
  if (op.op === "set") {
    const m = typeof op.path === "string" ? SKIP.exec(op.path) : null;
    return m && typeof op.value === "boolean" ? Number(m[1]) : null;
  }
  return slideIndexOf(op.path);
}

/** Plan one change to the entry's slide list. */
export function planEntryOp(ctx: EntryContext, op: EntryOp): EntryPlanned {
  const entry = ctx.entry;
  const source = ctx.read(entry);
  if (source === null) return refuse("stale", SLIDE_WORDS.stale);
  const index = opIndex(op);
  if (index === null) return refuse("invalid", SLIDE_WORDS.invalid);
  const array = slideArray(source);
  if (!array) return refuse("code", SLIDE_WORDS.code);
  const items = array.items;
  if (items.length !== ctx.files.length) return refuse("stale", SLIDE_WORDS.stale);
  const item: SlideArrayItem | undefined = items[index];
  if (!item) return refuse("stale", SLIDE_WORDS.stale);
  if (!item.ident) return refuse("code", SLIDE_WORDS.code);
  const splices: Splice[] = [];
  const changes: FileChange[] = [];
  let focus = index;
  let created: string | undefined;

  if (op.op === "move") {
    const to = op.to && typeof op.to === "object" && op.to.list === "slides" ? op.to.index : NaN;
    if (!Number.isInteger(to) || to < 0 || to >= items.length) return refuse("invalid", SLIDE_WORDS.edge);
    if (to === index) return { ok: true, changes: [], selection: rail(index) };
    // The items' texts change places; separators and comments stay where they are.
    const texts = items.map((it) => source.slice(it.from, it.to));
    const order = texts.slice();
    const [moved] = order.splice(index, 1);
    order.splice(to, 0, moved!);
    for (let k = Math.min(index, to); k <= Math.max(index, to); k++) {
      if (order[k] !== texts[k]) splices.push({ from: items[k]!.from, to: items[k]!.to, expect: texts[k]!, insert: order[k]! });
    }
    focus = to;
  } else if (op.op === "set") {
    if (item.skip === op.value) return { ok: true, changes: [], selection: rail(index) };
    splices.push({ from: item.from, to: item.to, expect: source.slice(item.from, item.to), insert: itemText(item.ident, op.value) });
  } else if (op.op === "remove") {
    const next = items[index + 1];
    const prev = items[index - 1];
    const after = source.slice(item.to, next?.from ?? array.to);
    const comma = /^\s*,/.exec(after);
    if (next && comma) {
      // The item, its comma and the white space up to whatever follows (a comment stays).
      let end = item.to + comma[0].length;
      while (end < next.from && /\s/.test(source[end]!)) end++;
      splices.push({ from: item.from, to: end, expect: source.slice(item.from, end), insert: "" });
    } else if (prev && plainGap(source.slice(prev.to, item.from))) {
      splices.push({ from: prev.to, to: item.to, expect: source.slice(prev.to, item.to), insert: "" });
    } else {
      const end = comma ? item.to + comma[0].length : item.to;
      splices.push({ from: item.from, to: end, expect: source.slice(item.from, end), insert: "" });
    }
    // Its import goes too when nothing else in the entry uses the name.
    const imp = importOf(source, item.ident);
    if (imp?.only) {
      const elsewhere = uses(source.slice(0, imp.from) + source.slice(imp.to, item.from) + source.slice(item.to), item.ident);
      if (elsewhere === 0) splices.push({ from: imp.from, to: imp.to, expect: source.slice(imp.from, imp.to), insert: "" });
    }
    focus = Math.min(index, items.length - 2);
  } else if (op.op === "insert" && "copyOf" in op.value) {
    // A copy of a slide of this entry (Duplicate: right after it; Paste: after the
    // slide `index`), its file next to the original's, imported the same way.
    const from = op.value.copyOf;
    const orig = Number.isInteger(from) && from >= 0 ? items[from] : undefined;
    if (!orig) return refuse("stale", SLIDE_WORDS.stale);
    if (!orig.ident) return refuse("code", SLIDE_WORDS.code);
    const file = ctx.files[from];
    if (!file) return refuse("code", SLIDE_WORDS.code);
    const text = ctx.read(file);
    const imp = importOf(source, orig.ident);
    if (text === null || !imp) return refuse("code", SLIDE_WORDS.code);
    const copy = copyFile(file, ctx.exists);
    const name = copyName(source, orig.ident);
    const spec = copy ? copySpec(imp.spec, file, copy) : null;
    if (!copy || !name || !spec) return refuse("invalid", SLIDE_WORDS.invalid);
    const q = imp.quote;
    const clause = imp.form === "default" ? name : imp.form === "namespace" ? `* as ${name}` : `{ ${imp.imported} as ${name} }`;
    const line = `${imp.indent}import ${clause} from ${q}${spec}${q}${imp.semi ? ";" : ""}\n`;
    // The new import goes right after the original's line.
    const endsLine = source[imp.to - 1] === "\n";
    splices.push({ from: imp.to, to: imp.to, expect: "", insert: endsLine ? line : `\n${line.slice(0, -1)}` });
    splices.push({ from: item.to, to: item.to, expect: "", insert: separator(source, array, index) + itemText(name, orig.skip) });
    changes.push({ file: copy, create: text });
    focus = index + 1;
  } else if (op.op === "insert" && "file" in op.value) {
    const t = op.value.file;
    if (!t || typeof t.text !== "string" || typeof t.suffix !== "string" || typeof t.hint !== "string") return refuse("invalid", SLIDE_WORDS.invalid);
    const after = ctx.files[index];
    if (!after) return refuse("stale", SLIDE_WORDS.stale);
    const imp = importOf(source, item.ident);
    if (!imp || imp.form === "named") return refuse("code", SLIDE_WORDS.code);
    const file = newSlideFile(after, t.suffix, ctx.exists, ctx.files);
    const name = freeName(source, t.hint);
    const spec = file ? copySpec(imp.spec, after, file) : null;
    if (!file || !name || !spec) return refuse("invalid", SLIDE_WORDS.invalid);
    const q = imp.quote;
    const clause = imp.form === "default" ? name : `* as ${name}`;
    const line = `${imp.indent}import ${clause} from ${q}${spec}${q}${imp.semi ? ";" : ""}\n`;
    const endsLine = source[imp.to - 1] === "\n";
    const component = name[0]!.toUpperCase() + name.slice(1);
    splices.push({ from: imp.to, to: imp.to, expect: "", insert: endsLine ? line : `\n${line.slice(0, -1)}` });
    splices.push({ from: item.to, to: item.to, expect: "", insert: separator(source, array, index) + name });
    changes.push({ file, create: t.text.replaceAll("__NAME__", component) });
    created = file;
    focus = index + 1;
  } else return refuse("invalid", SLIDE_WORDS.invalid);

  if (splices.length === 0) return { ok: true, changes, selection: rail(focus) };
  const sorted = orderedSplices(splices);
  if (!sorted || !splicesFit(source, sorted)) return refuse("invalid", SLIDE_WORDS.invalid);
  return { ok: true, changes: [{ file: entry, splices: sorted }, ...changes], selection: rail(focus), ...(created ? { file: created } : {}) };
}
