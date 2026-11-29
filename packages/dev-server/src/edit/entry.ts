// The deck entry as the editor reads it: which slides its `slides={[...]}` list
// names plainly, which it skips, how a slide's file is imported, and where a new
// slide's file goes. The changes to the list are ops of the document model
// (model/entry.ts). Pure and browser-safe.

import { slideArray } from "@liebstoeckel/build/slides";
import type { Splice } from "./splice";

/** One file's part of a change: splices on it, or the file created with this text. */
export type FileChange = { file: string; splices: Splice[] } | { file: string; create: string };

export type SlideAction =
  | { kind: "move"; from: number; to: number }
  | { kind: "duplicate"; index: number }
  /** A copy of slide `from` (copied on the rail), right after slide `index`. */
  | { kind: "paste"; index: number; from: number }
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

const SPEC = /^\.{1,2}\/[A-Za-z0-9._@/-]+$/;
const SAFE_FILE = /^[A-Za-z0-9._@-]+(\/[A-Za-z0-9._@-]+)*$/;

/** An import statement on one line of the entry that binds `name`. */
export interface ImportLine {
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

export function importOf(source: string, name: string): ImportLine | null {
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
export function uses(text: string, name: string): number {
  return text.split(new RegExp(`(?<![\\w$])${name.replace(/\$/g, "\\$")}(?![\\w$])`)).length - 1;
}

/** The text with its comments blanked out (strings are kept as they are, so a `//` in
 *  one is no comment): what the code itself says. */
export function withoutComments(text: string): string {
  let out = "";
  let i = 0;
  while (i < text.length) {
    const c = text[i]!;
    if (c === '"' || c === "'" || c === "`") {
      let j = i + 1;
      while (j < text.length && text[j] !== c && (c === "`" || text[j] !== "\n")) j += text[j] === "\\" ? 2 : 1;
      out += text.slice(i, j + 1);
      i = j + 1;
    } else if (c === "/" && text[i + 1] === "/") {
      const end = text.indexOf("\n", i);
      const j = end < 0 ? text.length : end;
      out += " ".repeat(j - i);
      i = j;
    } else if (c === "/" && text[i + 1] === "*") {
      const end = text.indexOf("*/", i + 2);
      const j = end < 0 ? text.length : end + 2;
      out += text.slice(i, j).replace(/[^\n]/g, " ");
      i = j;
    } else {
      out += c;
      i++;
    }
  }
  return out;
}

/** The specifier for the copy: the original with its last segment's stem renamed
 *  the way the file was. Null when the specifier does not name the file directly. */
export function copySpec(spec: string, file: string, copy: string): string | null {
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
