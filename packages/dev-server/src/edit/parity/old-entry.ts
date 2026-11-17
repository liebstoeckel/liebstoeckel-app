// Slide actions by hand: moving, duplicating, skipping and deleting a slide, as
// changes to the deck entry's `slides={[...]}` array (and, to duplicate, a copy of
// the slide's file next to it). The array is read with every item's place in the
// source, so a change touches only the items it moves and keeps the entry's
// formatting and comments. A slide the entry does not name plainly (an inline
// element, a call, a spread) is not changed by hand. Pure and browser-safe.

import { slideArray, type SlideArray, type SlideArrayItem } from "@liebstoeckel/build/slides";
import { orderedSplices, splicesFit, type Splice } from "../splice";
import type { Refusal } from "../plan";

/** One file's part of a change: splices on it, or the file created with this text. */
export type FileChange = { file: string; splices: Splice[] } | { file: string; create: string };

export type SlideAction =
  | { kind: "move"; from: number; to: number }
  | { kind: "duplicate"; index: number }
  | { kind: "skip"; index: number; skip: boolean }
  | { kind: "delete"; index: number };

export interface EntryContext {
  /** The deck entry, deck-relative. */
  entry: string;
  read(file: string): string | null;
  exists(file: string): boolean;
  /** The slide files by index, from the slide map (null where it cannot tell). */
  files: readonly (string | null)[];
}

export type SlidePlanned = { ok: true; changes: FileChange[]; /** The slide to show afterwards. */ focus: number } | { ok: false; refusal: Refusal };

export const SLIDE_WORDS = {
  code: "This slide is built in code in the deck's entry. The assistant can change it.",
  stale: "The deck changed since this list was shown. Try again in a moment.",
  invalid: "This change cannot be made by hand. Ask the assistant.",
  edge: "This slide cannot move further that way.",
} as const;

const refuse = (code: Refusal["code"], words: string): SlidePlanned => ({ ok: false, refusal: { code, words } });

const IDENT = /^[A-Za-z_$][\w$]*$/;
const SPEC = /^\.{1,2}\/[A-Za-z0-9._@/-]+$/;
const SAFE_FILE = /^[A-Za-z0-9._@-]+(\/[A-Za-z0-9._@-]+)*$/;

/** An import statement on one line of the entry that binds `name`. */
interface ImportLine {
  /** The whole line, newline included: [from, to). */
  from: number;
  to: number;
  indent: string;
  form: "default" | "namespace" | "named";
  /** For a named import, the exported name it binds `name` to. */
  imported?: string;
  /** The specifier as written, and its quote. */
  spec: string;
  quote: string;
  semi: boolean;
  /** Whether `name` is the only name the statement binds. */
  only: boolean;
}

function importOf(source: string, name: string): ImportLine | null {
  const re = /^([ \t]*)import[ \t]+([^\n;]*?)[ \t]+from[ \t]*(["'])([^"'\n]+)\3[ \t]*(;?)[ \t]*(?:\r?\n|$)/gm;
  for (const m of source.matchAll(re)) {
    const clause = m[2]!.trim();
    const base = { from: m.index!, to: m.index! + m[0].length, indent: m[1]!, spec: m[4]!, quote: m[3]!, semi: m[5] === ";" };
    if (clause === name) return { ...base, form: "default", only: true };
    const ns = /^\*\s*as\s+([A-Za-z_$][\w$]*)$/.exec(clause);
    if (ns && ns[1] === name) return { ...base, form: "namespace", only: true };
    const named = /^(?:([A-Za-z_$][\w$]*)\s*,\s*)?\{([^}]*)\}$/.exec(clause);
    if (named) {
      const parts = named[2]!.split(",").map((p) => p.trim()).filter(Boolean);
      for (const p of parts) {
        const pm = /^([A-Za-z_$][\w$]*)(?:\s+as\s+([A-Za-z_$][\w$]*))?$/.exec(p);
        if (pm && (pm[2] ?? pm[1]) === name) return { ...base, form: "named", imported: pm[1]!, only: parts.length === 1 && !named[1] };
      }
      if (named[1] === name) return { ...base, form: "default", only: false };
    }
    const both = /^([A-Za-z_$][\w$]*)\s*,/.exec(clause);
    if (both && both[1] === name) return { ...base, form: "default", only: false };
  }
  return null;
}

/** How often `name` appears in `text` as a whole word. */
function uses(text: string, name: string): number {
  return text.split(new RegExp(`(?<![\\w$])${name.replace(/\$/g, "\\$")}(?![\\w$])`)).length - 1;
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

/** The specifier for the copy: the original with its last segment's stem renamed
 *  the way the file was. Null when the specifier does not name the file directly. */
function copySpec(spec: string, file: string, copy: string): string | null {
  const base = file.slice(file.lastIndexOf("/") + 1);
  const copyBase = copy.slice(copy.lastIndexOf("/") + 1);
  const stem = base.slice(0, base.lastIndexOf("."));
  const copyStem = copyBase.slice(0, copyBase.lastIndexOf("."));
  const last = spec.slice(spec.lastIndexOf("/") + 1);
  let next: string;
  if (last === base) next = spec.slice(0, spec.length - base.length) + copyBase;
  else if (last === stem) next = spec.slice(0, spec.length - stem.length) + copyStem;
  else return null;
  return SPEC.test(next) ? next : null;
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

/** Plan one slide action on the entry. */
export function planSlideAction(ctx: EntryContext, action: SlideAction): SlidePlanned {
  const entry = ctx.entry;
  const source = ctx.read(entry);
  if (source === null) return refuse("stale", SLIDE_WORDS.stale);
  const array = slideArray(source);
  if (!array) return refuse("from-code", SLIDE_WORDS.code);
  const items = array.items;
  if (items.length !== ctx.files.length) return refuse("stale", SLIDE_WORDS.stale);
  const index = action.kind === "move" ? action.from : action.index;
  const item: SlideArrayItem | undefined = items[index];
  if (!item) return refuse("stale", SLIDE_WORDS.stale);
  if (!item.ident) return refuse("from-code", SLIDE_WORDS.code);
  const splices: Splice[] = [];
  const changes: FileChange[] = [];
  let focus = index;

  switch (action.kind) {
    case "move": {
      const to = action.to;
      if (!Number.isInteger(to) || to < 0 || to >= items.length) return refuse("invalid", SLIDE_WORDS.edge);
      if (to === index) return { ok: true, changes: [], focus: index };
      // The items' texts change places; separators and comments stay where they are.
      const texts = items.map((it) => source.slice(it.from, it.to));
      const order = texts.slice();
      const [moved] = order.splice(index, 1);
      order.splice(to, 0, moved!);
      for (let k = Math.min(index, to); k <= Math.max(index, to); k++) {
        if (order[k] !== texts[k]) splices.push({ from: items[k]!.from, to: items[k]!.to, expect: texts[k]!, insert: order[k]! });
      }
      focus = to;
      break;
    }
    case "skip": {
      if (item.skip === action.skip) return { ok: true, changes: [], focus: index };
      splices.push({ from: item.from, to: item.to, expect: source.slice(item.from, item.to), insert: itemText(item.ident, action.skip) });
      break;
    }
    case "delete": {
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
      break;
    }
    case "duplicate": {
      const file = ctx.files[index];
      if (!file) return refuse("from-code", SLIDE_WORDS.code);
      const text = ctx.read(file);
      const imp = importOf(source, item.ident);
      if (text === null || !imp) return refuse("from-code", SLIDE_WORDS.code);
      const copy = copyFile(file, ctx.exists);
      const name = copyName(source, item.ident);
      const spec = copy ? copySpec(imp.spec, file, copy) : null;
      if (!copy || !name || !spec) return refuse("invalid", SLIDE_WORDS.invalid);
      const q = imp.quote;
      const clause = imp.form === "default" ? name : imp.form === "namespace" ? `* as ${name}` : `{ ${imp.imported} as ${name} }`;
      const line = `${imp.indent}import ${clause} from ${q}${spec}${q}${imp.semi ? ";" : ""}\n`;
      // The new import goes right after the original's line.
      const endsLine = source[imp.to - 1] === "\n";
      splices.push({ from: imp.to, to: imp.to, expect: "", insert: endsLine ? line : `\n${line.slice(0, -1)}` });
      splices.push({ from: item.to, to: item.to, expect: "", insert: separator(source, array, index) + itemText(name, item.skip) });
      changes.push({ file: copy, create: text });
      focus = index + 1;
      break;
    }
  }
  if (splices.length === 0) return { ok: true, changes, focus };
  const sorted = orderedSplices(splices);
  if (!sorted || !splicesFit(source, sorted)) return refuse("invalid", SLIDE_WORDS.invalid);
  return { ok: true, changes: [{ file: entry, splices: sorted }, ...changes], focus };
}

/** What the rail may offer for each slide: whether the entry names it plainly. */
export function slideActionable(source: string | null, count: number): boolean[] {
  const array = source === null ? null : slideArray(source);
  if (!array || array.items.length !== count) return Array.from({ length: count }, () => false);
  return array.items.map((i) => i.ident !== null);
}

/** Which slides the entry marks as skipped (`{ slide: X, skip: true }`), by index. */
export function skippedInEntry(source: string | null): boolean[] {
  const array = source === null ? null : slideArray(source);
  return array ? array.items.map((i) => i.skip) : [];
}

/** A free import name for a new slide: `<hint>`, then `<hint>2` and on. */
function freeName(source: string, hint: string): string | null {
  for (let n = 1; n < 100; n++) {
    const candidate = `${hint}${n === 1 ? "" : n}`;
    if (IDENT.test(candidate) && uses(source, candidate) === 0) return candidate;
  }
  return null;
}

/** A free file next to `file` for a new slide, named for what it holds: `<suffix>.tsx`,
 *  then `-2`... When the slide before is numbered (`02-highlights.tsx`), the new one
 *  takes the next number in the same form (`03-image.tsx`), or that slide's number
 *  with the next letter (`02a-image.tsx`) when the next number is taken; either only
 *  when no other slide file (`others`, in slide order) has it and it sorts before
 *  the slide after, so the files keep the slides' order. Else the plain name. */
export function newSlideFile(file: string, suffix: string, exists: (f: string) => boolean, others: readonly (string | null)[] = []): string | null {
  const slash = file.lastIndexOf("/");
  const dir = file.slice(0, slash + 1);
  // Never a folder outside the slide's own (a `.` or `..` in the path before it).
  if (dir.split("/").some((seg) => seg === "." || seg === "..")) return null;
  const NUMBERED = /^(\d{1,4})([a-z]?)([-_.])/;
  /** A numbered slide file in this folder: its number and letter. */
  const keyOf = (f: string | null | undefined): { n: number; l: string } | null => {
    if (!f || !f.startsWith(dir) || f.indexOf("/", dir.length) >= 0) return null;
    const m = NUMBERED.exec(f.slice(dir.length));
    return m ? { n: Number(m[1]), l: m[2]! } : null;
  };
  const before = (x: { n: number; l: string }, y: { n: number; l: string }) => x.n < y.n || (x.n === y.n && x.l < y.l);
  let prefix = "";
  const numbered = NUMBERED.exec(file.slice(slash + 1));
  const at = keyOf(file);
  if (numbered && at) {
    const [, digits, , sep] = numbered as unknown as [string, string, string, string];
    const used = new Set(others.map(keyOf).filter((k): k is { n: number; l: string } => !!k).map((k) => `${k.n}${k.l}`));
    const i = others.indexOf(file);
    const next = i >= 0 ? keyOf(others.slice(i + 1).find((o) => keyOf(o)) ?? null) : null;
    const fits = (k: { n: number; l: string }) => !used.has(`${k.n}${k.l}`) && before(at, k) && (!next || before(k, next));
    const pad = (n: number) => String(n).padStart(digits.length, "0");
    const tail = sep === "." ? "-" : sep;
    const candidates = [{ n: at.n + 1, l: "" }];
    for (let c = at.l ? at.l.charCodeAt(0) + 1 : 97; c <= 122; c++) candidates.push({ n: at.n, l: String.fromCharCode(c) });
    const k = candidates.find(fits);
    if (k) prefix = `${pad(k.n)}${k.l}${tail}`;
  }
  for (let n = 1; n < 100; n++) {
    const candidate = `${dir}${prefix}${suffix}${n === 1 ? "" : `-${n}`}.tsx`;
    if (SAFE_FILE.test(candidate) && !exists(candidate)) return candidate;
  }
  return null;
}

/** Whether a new slide can go after slide `index` by hand: the entry names that
 *  slide plainly, with a default or namespace import of its file. */
export function canAddSlideAfter(ctx: EntryContext, index: number): boolean {
  const source = ctx.read(ctx.entry);
  const array = source === null ? null : slideArray(source);
  const item = array?.items[index];
  if (!source || !array || !item?.ident || array.items.length !== ctx.files.length || !ctx.files[index]) return false;
  const imp = importOf(source, item.ident);
  return !!imp && imp.form !== "named";
}

/**
 * A new slide after slide `index`: its file (written next to that slide's file,
 * `text` with `__NAME__` standing for its component's name), an import in the
 * entry after that slide's import, in the same form, and an item in the slide list
 * after it.
 */
export function planAddSlide(ctx: EntryContext, index: number, suffix: string, nameHint: string, text: string): SlidePlanned & { file?: string } {
  const entry = ctx.entry;
  const source = ctx.read(entry);
  if (source === null) return refuse("stale", SLIDE_WORDS.stale);
  const array = slideArray(source);
  if (!array) return refuse("from-code", SLIDE_WORDS.code);
  const items = array.items;
  if (items.length !== ctx.files.length) return refuse("stale", SLIDE_WORDS.stale);
  const item = items[index];
  const after = ctx.files[index];
  if (!item || !after) return refuse("stale", SLIDE_WORDS.stale);
  if (!item.ident) return refuse("from-code", SLIDE_WORDS.code);
  const imp = importOf(source, item.ident);
  if (!imp || imp.form === "named") return refuse("from-code", SLIDE_WORDS.code);
  const file = newSlideFile(after, suffix, ctx.exists, ctx.files);
  const name = freeName(source, nameHint);
  const spec = file ? copySpec(imp.spec, after, file) : null;
  if (!file || !name || !spec) return refuse("invalid", SLIDE_WORDS.invalid);
  const q = imp.quote;
  const clause = imp.form === "default" ? name : `* as ${name}`;
  const line = `${imp.indent}import ${clause} from ${q}${spec}${q}${imp.semi ? ";" : ""}\n`;
  const endsLine = source[imp.to - 1] === "\n";
  const component = name[0]!.toUpperCase() + name.slice(1);
  const splices: Splice[] = [
    { from: imp.to, to: imp.to, expect: "", insert: endsLine ? line : `\n${line.slice(0, -1)}` },
    { from: item.to, to: item.to, expect: "", insert: separator(source, array, index) + name },
  ];
  const sorted = orderedSplices(splices);
  if (!sorted || !splicesFit(source, sorted)) return refuse("invalid", SLIDE_WORDS.invalid);
  return { ok: true, changes: [{ file: entry, splices: sorted }, { file, create: text.replaceAll("__NAME__", component) }], focus: index + 1, file };
}
