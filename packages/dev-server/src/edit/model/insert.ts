// Insert as an op: a part (text, a quote, a registry chart, a live poll, a picture
// stored with the deck) put on a slide, `{ op: "insert", list: "slide", after?,
// value }`. An MDX slide takes it after the block `after` names (`block.3`) or at
// its end; a TSX slide whose default export returns a plain element takes it before
// that element's closing tag; a layout slide's empty image place takes a picture;
// anything else goes on a new slide after it, as an insert into the entry's slide
// list. A poll also adds the poll plugin to the entry's `plugins` list. What the
// part is written as comes from insert.ts; the registry items and packages it
// `needs` are added by the host from the server, with the picture's record, in the
// same change. Pure and browser-safe.

import { mdxBlocks } from "../blocks";
import { quoteString } from "../literal-value";
import { flatten, scanCode } from "../jsx-scan";
import { orderedSplices, splicesFit, type Splice } from "../splice";
import { namedImports, specFor } from "../components";
import type { EntryContext, FileChange } from "../entry";
import { codeText, freeBinding, imageImports, imageSlug } from "../image";
import { checkPart, emptyImagePlace, insertWhere, INSERT_WORDS, partText, POLL, rootElement, slideText, type InsertPart, type PartImport } from "../insert";
import { planEntryOp } from "./entry";
import type { OpRefusal } from "./result";

/** A part put on a slide; `after`: the MDX block it goes after (`block.N`). */
export type InsertOp = { op: "insert"; list: "slide"; after?: string | null; value: InsertPart };

/** The deck as Insert sees it: the entry, the slide files and the slide on the stage. */
export interface SlideContext extends EntryContext {
  slide: number;
}

export type InsertPlanned =
  | {
      ok: true;
      changes: FileChange[];
      /** The slide to show afterwards. */
      focus: number;
      /** A new slide's file. */
      file?: string;
      /** Registry items and packages the deck needs for it (added when missing). */
      needs: { items: string[]; packages: string[] };
    }
  | { ok: false; code: OpRefusal; words: string };

const refuse = (code: OpRefusal, words: string) => ({ ok: false as const, code, words });

const BLOCK = /^block\.(0|[1-9]\d{0,3})$/;

/** The path of the MDX block a page names by its range, as Insert takes it (any top
 *  level block but the file's imports and exports); null when none is exactly there. */
export function blockPathAt(src: string, range: { from: number; to: number }): string | null {
  const i = mdxBlocks(src).findIndex((b) => b.from === range.from && b.to === range.to && b.kind !== "esm");
  return i < 0 ? null : `block.${i}`;
}

/** The `instance` a new poll needs: none for the deck's first poll. */
function pollInstance(ctx: SlideContext, extra: string[] = []): string | null {
  const taken = new Set<string>();
  let any = false;
  for (const f of new Set([...ctx.files.filter((x): x is string => !!x), ...extra])) {
    const src = ctx.read(f);
    if (!src || !src.includes("Plugin")) continue;
    const els = src.endsWith(".mdx") ? [] : flatten(scanCode(src) ?? []);
    const found = f.endsWith(".mdx") ? [...src.matchAll(/<Plugin\b[^>]*\bid=["']poll["'][^>]*>/g)].map((m) => m[0]) : els.filter((e) => e.name === "Plugin").map((e) => src.slice(e.from, e.openEnd));
    for (const tag of found) {
      if (!/\bid=["']poll["']/.test(tag)) continue;
      any = true;
      taken.add(/\binstance=["']([^"']*)["']/.exec(tag)?.[1] ?? "");
    }
  }
  if (!any) return null;
  for (let n = 2; n < 100; n++) if (!taken.has(`poll-${n}`)) return `poll-${n}`;
  return null;
}

/** An import of `name` from `spec` at the top of a file, unless it is there. */
function importSplice(src: string, name: string, spec: string, isDefault = false, file = ""): Splice | null | "taken" {
  if (isDefault) {
    if (new RegExp(`^\\s*import\\s+${name}\\s+from\\s*["']${spec.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")}["']`, "m").test(src)) return null;
  } else {
    const has = namedImports(src).find((b) => b.local === name);
    if (has) return has.spec === spec && has.imported === name ? null : "taken";
  }
  if (new RegExp(`(?<![\\w$.])${name}(?![\\w$])`).test(codeText(file, src).replace(/(["'`])(?:\\.|(?!\1).)*\1/g, '""'))) return "taken";
  // After the last import at the top of the file (or at its start).
  const re = /^[ \t]*import\s[^;]*?(?:from\s*)?["'][^"'\n]+["'][ \t]*;?[ \t]*(?:\r?\n|$)/gm;
  let at = 0;
  for (const m of src.matchAll(re)) {
    const before = src.slice(at, m.index);
    if (before.trim() && !/^(\s|\/\/[^\n]*\n|\/\*[\s\S]*?\*\/)*$/.test(before)) break;
    at = m.index! + m[0].length;
  }
  const semi = /import[^\n]*;\s*$/m.test(src) || !/^\s*import\s/m.test(src);
  const line = `import ${isDefault ? name : `{ ${name} }`} from "${spec}"${semi ? ";" : ""}\n`;
  const needsBreak = at > 0 && src[at - 1] !== "\n";
  const blank = at === 0 && src.length > 0 ? "\n" : "";
  return { from: at, to: at, expect: "", insert: (needsBreak ? "\n" : "") + line + blank };
}

/** The poll plugin in the entry's `<Present plugins={[...]}>` and its import. */
function pollEntrySplices(src: string): Splice[] | null {
  const present = flatten(scanCode(src) ?? []).find((e) => e.name === "Present");
  if (!present) return null;
  const out: Splice[] = [];
  const bound = /^[ \t]*import\s+([A-Za-z_$][\w$]*)\s+from\s*["']@liebstoeckel\/plugin-poll["']/m.exec(src)?.[1];
  let name = bound;
  if (!name) {
    name = ["poll", "pollPlugin", "livePoll"].find((n) => !new RegExp(`(?<![\\w$.])${n}(?![\\w$])`).test(src));
    if (!name) return null;
    const imp = importSplice(src, name, POLL, true);
    if (imp === "taken" || imp === null) return null;
    out.push(imp);
  }
  const attr = present.attrs.find((a) => a.name === "plugins");
  if (!attr) {
    const last = present.attrs[present.attrs.length - 1];
    const at = last ? last.to : present.nameTo;
    const multiline = last ? src.slice(present.nameTo, last.to).includes("\n") : false;
    const indent = last ? /^[ \t]*/.exec(src.slice(src.lastIndexOf("\n", last.from - 1) + 1))![0] : "";
    out.push({ from: at, to: at, expect: "", insert: `${multiline ? `\n${indent}` : " "}plugins={[${name}]}` });
    return out;
  }
  if (!attr.value) return null;
  const body = src.slice(attr.value.from, attr.value.to);
  const list = /^\{\s*\[([\s\S]*)\]\s*\}$/.exec(body);
  if (!list) return null;
  const names = list[1]!.split(",").map((s) => s.trim()).filter(Boolean);
  if (!names.every((n) => /^[A-Za-z_$][\w$]*$/.test(n))) return null;
  if (names.includes(name)) return out;
  const close = attr.value.from + body.lastIndexOf("]");
  const inner = list[1]!;
  const trailing = /,\s*$/.test(inner);
  const insert = names.length === 0 ? name : trailing ? ` ${name},` : `, ${name}`;
  const at = names.length === 0 ? close : trailing ? close - (inner.length - inner.trimEnd().length) : close - (inner.length - inner.trimEnd().length);
  out.push({ from: at, to: at, expect: "", insert });
  return out;
}

const indentOf = (src: string, at: number) => /^[ \t]*/.exec(src.slice(src.lastIndexOf("\n", at - 1) + 1))![0];

/** The name a slide file shows a picture under: the file's own import of it, or a
 *  free name for a new one. */
function imageBinding(file: string, src: string, path: string): { name: string; imported: boolean } | null {
  const has = imageImports(file, src).find((i) => i.path === path);
  if (has) return { name: has.local, imported: true };
  const base = path.slice(path.lastIndexOf("/") + 1);
  const name = freeBinding(src, imageSlug(base), file);
  return name ? { name, imported: false } : null;
}

/** Plan inserting a part on slide `ctx.slide`. */
export function planInsertOp(ctx: SlideContext, op: InsertOp): InsertPlanned {
  if (!op || op.op !== "insert" || op.list !== "slide" || !op.value || typeof op.value !== "object") return refuse("invalid", INSERT_WORDS.invalid);
  if (op.after != null && (typeof op.after !== "string" || !BLOCK.test(op.after))) return refuse("invalid", INSERT_WORDS.invalid);
  let part = op.value;
  if (!checkPart(part)) return refuse("invalid", part.kind === "image" ? INSERT_WORDS.image : part.kind === "layout" ? INSERT_WORDS.layout : INSERT_WORDS.poll);
  if (part.kind === "poll") part = { ...part, question: part.question.trim(), options: part.options.map((o) => o.trim()).filter(Boolean) };
  const where = insertWhere(ctx, part.kind);
  if (where.where === null) return refuse("code", where.why);
  if (where.where === "place" && part.kind === "image") return planImagePlace(ctx, part);
  const instance = part.kind === "poll" ? pollInstance(ctx) : null;
  const entryChanges: Splice[] = [];
  const packages = new Set<string>();
  if (part.kind === "poll") {
    const src = ctx.read(ctx.entry);
    const s = src === null ? null : pollEntrySplices(src);
    if (!s) return refuse("code", INSERT_WORDS.entry);
    entryChanges.push(...s);
  }

  if (where.where === "new-slide") {
    const t = slideText(part, instance);
    if (!t) return refuse("invalid", INSERT_WORDS.invalid);
    const planned = planEntryOp(ctx, { op: "insert", list: "slides", index: ctx.slide + 1, value: { file: { suffix: t.suffix, hint: t.hint, text: t.text } } });
    if (!planned.ok) return planned;
    const changes = planned.changes.map((c) => {
      if (!("create" in c)) return c;
      if (part.kind === "chart") return { file: c.file, create: c.create.replace("__CHART__", specFor(c.file, part.item.targets[0]!)) };
      if (part.kind === "layout" && part.chart) return { file: c.file, create: c.create.replace("__CHART__", specFor(c.file, part.chart.targets[0]!)) };
      if (part.kind === "image") return { file: c.file, create: c.create.replace("__IMAGE__", specFor(c.file, part.path)) };
      return c;
    });
    for (const p of t.needs.packages) packages.add(p);
    const all = mergeEntry(changes, ctx.entry, entryChanges, ctx);
    if (!all) return refuse("invalid", INSERT_WORDS.invalid);
    return { ok: true, changes: all, focus: planned.selection.slides[0]!, ...(planned.file ? { file: planned.file } : {}), needs: { items: t.needs.items, packages: [...packages] } };
  }

  const file = ctx.files[ctx.slide]!;
  const src = ctx.read(file);
  if (src === null) return refuse("stale", INSERT_WORDS.stale);
  const mdx = file.endsWith(".mdx");
  const splices: Splice[] = [];
  let at: number;
  let indent = "";
  let pre = "";
  let post = "";
  if (mdx) {
    const n = op.after ? Number(BLOCK.exec(op.after)![1]) : -1;
    const found = n >= 0 ? mdxBlocks(src)[n] : undefined;
    const block = found && found.kind !== "esm" ? found : undefined;
    if (block) {
      at = block.to;
      pre = "\n\n";
    } else {
      at = src.length;
      const trimmed = src.replace(/\s+$/, "");
      // At the end: one blank line before the part, a newline after it.
      splices.push({ from: trimmed.length, to: src.length, expect: src.slice(trimmed.length), insert: "" });
      at = src.length;
      pre = trimmed.length ? "\n\n" : "";
      post = "\n";
    }
  } else {
    const root = rootElement(src);
    if (!root || root.selfClosing) return refuse("stale", INSERT_WORDS.stale);
    const lineStart = src.lastIndexOf("\n", root.closeFrom - 1) + 1;
    const onOwnLine = !src.slice(lineStart, root.closeFrom).trim();
    const last = root.children[root.children.length - 1];
    indent = last ? indentOf(src, last.from) : indentOf(src, root.from) + "  ";
    if (onOwnLine) {
      at = lineStart;
      pre = indent;
      post = "\n";
    } else {
      at = root.closeFrom;
    }
  }
  const image = part.kind === "image" ? imageBinding(file, src, part.path) : undefined;
  if (image === null) return refuse("invalid", INSERT_WORDS.name);
  const t = partText(part, mdx, indent, instance, image);
  if (!t) return refuse("invalid", INSERT_WORDS.invalid);
  for (const imp of t.imports) {
    const spec = typeof imp.spec === "string" ? imp.spec : imp.spec(file);
    const s = importSplice(src, imp.name, spec, imp.isDefault, file);
    if (s === "taken") return refuse("invalid", INSERT_WORDS.name);
    if (s) splices.push(s);
  }
  for (const p of t.needs.packages) packages.add(p);
  splices.push({ from: at, to: at, expect: "", insert: pre + t.text + post });
  // Two inserts at one place (an import at the very end of an empty file) stay in order.
  const merged = mergeSamePlace(splices);
  const sorted = orderedSplices(merged);
  if (!sorted || !splicesFit(src, sorted)) return refuse("invalid", INSERT_WORDS.invalid);
  const all = mergeEntry([{ file, splices: sorted }], ctx.entry, entryChanges, ctx);
  if (!all) return refuse("invalid", INSERT_WORDS.invalid);
  return { ok: true, changes: all, focus: ctx.slide, needs: { items: t.needs.items, packages: [...packages] } };
}

/** A picture into the empty image place of the slide's layout: the import and the
 *  layout's `image` prop. */
function planImagePlace(ctx: SlideContext, part: Extract<InsertPart, { kind: "image" }>): InsertPlanned {
  const file = ctx.files[ctx.slide]!;
  const src = ctx.read(file);
  const found = src === null ? null : emptyImagePlace(file, src);
  if (src === null || !found) return refuse("stale", INSERT_WORDS.stale);
  const image = imageBinding(file, src, part.path);
  if (!image) return refuse("invalid", INSERT_WORDS.name);
  const splices: Splice[] = [];
  if (!image.imported) {
    const s = importSplice(src, image.name, specFor(file, part.path), true, file);
    if (s === "taken") return refuse("invalid", INSERT_WORDS.name);
    if (s) splices.push(s);
  }
  const el = found.el;
  const last = el.attrs[el.attrs.length - 1];
  const at = last ? last.to : el.nameTo;
  const multiline = last ? src.slice(el.nameTo, last.to).includes("\n") : false;
  const indent = last ? indentOf(src, last.from) : "";
  splices.push({ from: at, to: at, expect: "", insert: `${multiline ? `\n${indent}` : " "}image={{ src: ${image.name}, alt: ${quoteString(part.alt ?? "")} }}` });
  const sorted = orderedSplices(mergeSamePlace(splices));
  if (!sorted || !splicesFit(src, sorted)) return refuse("invalid", INSERT_WORDS.invalid);
  return { ok: true, changes: [{ file, splices: sorted }], focus: ctx.slide, needs: { items: [], packages: [] } };
}

function mergeSamePlace(splices: Splice[]): Splice[] {
  const out: Splice[] = [];
  for (const s of splices) {
    const same = out.find((o) => o.from === s.from && o.to === s.from && s.to === s.from);
    if (same) same.insert += s.insert;
    else out.push({ ...s });
  }
  return out;
}

/** The entry's poll splices joined with any entry change already planned; null
 *  when they do not fit together. */
function mergeEntry(changes: FileChange[], entry: string, extra: Splice[], ctx: SlideContext): FileChange[] | null {
  if (extra.length === 0) return changes;
  const i = changes.findIndex((c) => c.file === entry && "splices" in c);
  const base = i < 0 ? [] : (changes[i] as { file: string; splices: Splice[] }).splices;
  const sorted = orderedSplices(mergeSamePlace([...base, ...extra]));
  if (!sorted || !splicesFit(ctx.read(entry) ?? "", sorted)) return null;
  return i < 0 ? [...changes, { file: entry, splices: sorted }] : changes.map((x, k) => (k === i ? { file: entry, splices: sorted } : x));
}
