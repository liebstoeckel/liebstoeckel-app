// Inserting a part by hand: text, a quote, a registry chart, a live poll or a
// picture already stored with the deck (the caller names its path), placed
// where the slide's file has room for it. An MDX slide takes it after the selected
// block or at its end; a TSX slide whose default export returns a plain element
// (`<div>`) takes it before that element's closing tag; a slide built from a
// layout component has fixed places, so the part goes on a new slide after it.
// A chart starts with its schema's defaults written out as literals; a poll gets
// its own `instance` when the deck has one already, and the entry's `plugins`
// list gets the poll plugin. A picture is imported by its path and shown with
// `<Image>` in its own shape; on a layout slide with an empty image place it goes
// there, and otherwise on a new `ImageSlide`. The caller adds the files and packages
// `needs` names (the registry's files, `package.json`), from the server, and the
// picture's record. Pure and browser-safe.

import { canAddSlideAfter, planAddSlide, type EntryContext, type FileChange } from "./old-entry";
import { mdxBlocks } from "../blocks";
import { flatten, scanCode, type JsxElement } from "../jsx-scan";
import { literalText, quoteString } from "../literal-value";
import { namedImports, specFor, type CatalogEntry } from "./old-components";
import { orderedSplices, splicesFit, type Splice } from "../splice";
import type { Refusal } from "../plan";
import { attrString, codeText, fittedSize, freeBinding, imageImports, imageSlug } from "../image";
import { layoutElement } from "../rich";
import { attrOf } from "../jsx-scan";

export type InsertPart =
  | { kind: "text" }
  | { kind: "quote" }
  | { kind: "chart"; item: CatalogEntry; size?: { width: number; height: number } }
  | { kind: "poll"; question: string; options: string[] }
  /** A picture stored with the deck: its deck path (`assets/counter.webp`) and pixel size. */
  | { kind: "image"; path: string; width: number; height: number; alt?: string };

export interface InsertContext extends EntryContext {
  /** The slide on the stage, by index. */
  slide: number;
  /** An MDX block selected on the stage: the part goes after it. */
  after?: { file: string; from: number; to: number } | null;
}

/** `place`: a layout slide's empty image place takes the picture. */
export type InsertWhere = { where: "slide" } | { where: "place" } | { where: "new-slide" } | { where: null; why: string };

export type InsertPlanned =
  | {
      ok: true;
      changes: FileChange[];
      /** The slide to show afterwards. */
      focus: number;
      /** Registry items and packages the deck needs for it (added when missing). */
      needs: { items: string[]; packages: string[] };
    }
  | { ok: false; refusal: Refusal };

export const INSERT_WORDS = {
  code: "This slide is built in code, so a part cannot be placed on it by hand, and the deck's main file does not list it plainly. Ask the assistant.",
  name: "This slide already uses that name for something else. Ask the assistant.",
  entry: "The deck's main file does not show its <Present> plainly, so the poll cannot be switched on by hand. Ask the assistant.",
  poll: "A poll needs a question and at least two options.",
  stale: "The slide changed since this was shown. Try again in a moment.",
  invalid: "This part cannot be inserted by hand. Ask the assistant.",
  image: "This is not a picture of the deck. Add the file again.",
} as const;

/** Layouts with an image place a picture can go into while it is empty. */
const IMAGE_PLACES = new Set(["TitleSlide", "ImageSlide"]);

/** A picture's deck path as Insert takes it: a relative path to an image file. */
const IMAGE_PATH = /^(?!.*\.\.)(?!\/)[A-Za-z0-9_][A-Za-z0-9_./-]{0,200}\.(webp|png|jpe?g|gif)$/i;

/** The layout element of a TSX slide whose image place is empty, or null. */
function emptyImagePlace(file: string, src: string): ReturnType<typeof layoutElement> {
  if (!/\.(tsx|jsx)$/.test(file)) return null;
  const found = layoutElement(file, src);
  if (!found || !IMAGE_PLACES.has(found.layout) || attrOf(found.el, "image")) return null;
  // Only a layout element whose attributes are all named (no spread that could set it).
  if (found.el.attrs.some((a) => a.name === null)) return null;
  return found;
}

const refuse = (code: Refusal["code"], words: string) => ({ ok: false as const, refusal: { code, words } });

const COMPONENTS = "@liebstoeckel/components";
const ENGINE = "@liebstoeckel/engine";
const POLL = "@liebstoeckel/plugin-poll";
export const MAX_POLL_OPTIONS = 8;

const exportOf = (item: CatalogEntry) => (item.exports ?? "").split(",")[0]!.trim();

/** The element a TSX slide's default export returns, when it returns one directly. */
function rootElement(src: string): JsxElement | null {
  const m = /export\s+default\s+(?:async\s+)?function\b|export\s+default\s*\(/.exec(src);
  if (!m) return null;
  const top = scanCode(src);
  if (!top) return null;
  return [...top].sort((a, b) => a.from - b.from).find((e) => e.from > m.index) ?? null;
}

/** Where a part would go on slide `ctx.slide` (a picture may take a layout's image place). */
export function insertWhere(ctx: InsertContext, kind?: InsertPart["kind"]): InsertWhere {
  const file = ctx.files[ctx.slide];
  const src = file ? ctx.read(file) : null;
  if (file && src !== null) {
    if (file.endsWith(".mdx")) return { where: "slide" };
    if (kind === "image" && emptyImagePlace(file, src)) return { where: "place" };
    if (/\.(tsx|jsx)$/.test(file)) {
      const root = rootElement(src);
      if (root && /^[a-z]/.test(root.name) && !root.selfClosing) return { where: "slide" };
    }
  }
  return canAddSlideAfter(ctx, ctx.slide) ? { where: "new-slide" } : { where: null, why: INSERT_WORDS.code };
}

/** Rows written one per line, the rest on one line. */
function formatData(value: unknown, indent: string): string | null {
  if (Array.isArray(value) && value.length > 0 && value.every((v) => v && typeof v === "object" && !Array.isArray(v))) {
    const rows = value.map((r) => literalText(r));
    if (rows.some((r) => r === null)) return null;
    return `[\n${rows.map((r) => `${indent}  ${r}`).join(",\n")},\n${indent}]`;
  }
  return literalText(value);
}

function chartElement(item: CatalogEntry, indent: string, size?: { width: number; height: number }): string | null {
  const name = exportOf(item);
  const schema = item.propsSchema;
  const dp = item.dataProp;
  if (!name || !schema) return null;
  const attrs: string[] = [];
  if (dp) {
    const data = formatData(schema.properties[dp]?.default, indent);
    if (data === null) return null;
    attrs.push(`${dp}={${data}}`);
  }
  // Required props without a default get a plain value (a sparkline's id).
  for (const r of schema.required ?? []) {
    if (r === dp || schema.properties[r]?.default !== undefined) continue;
    if (schema.properties[r]?.type !== "string") return null;
    attrs.push(`${r}="${item.name}"`);
  }
  if (size && schema.properties.width && schema.properties.height) attrs.push(`width={${size.width}}`, `height={${size.height}}`);
  return `<${name} ${attrs.join(" ")} />`;
}

function pollElement(question: string, options: string[], instance: string | null): string {
  const props = `{{ question: ${quoteString(question)}, options: ${literalText(options)} }}`;
  return `<Plugin id="poll"${instance ? ` instance=${JSON.stringify(instance)}` : ""} props=${props} />`;
}

/** The `instance` a new poll needs: none for the deck's first poll. */
function pollInstance(ctx: InsertContext, extra: string[] = []): string | null {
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

type PartImport = { name: string; spec: string | ((file: string) => string); isDefault?: boolean };

/** The text for a part placed on a slide, and the imports it needs. */
function partText(part: InsertPart, mdx: boolean, indent: string, instance: string | null, image?: { name: string; imported: boolean }): { text: string; imports: PartImport[]; needs: { items: string[]; packages: string[] } } | null {
  switch (part.kind) {
    case "text":
      return mdx ? { text: "New text", imports: [], needs: { items: [], packages: [] } } : { text: "<Text>New text</Text>", imports: [{ name: "Text", spec: COMPONENTS }], needs: { items: [], packages: [COMPONENTS] } };
    case "quote":
      return mdx
        ? { text: "> A quote", imports: [], needs: { items: [], packages: [] } }
        : { text: '<blockquote className="border-l-4 border-accent pl-6 text-3xl italic text-text">A quote</blockquote>', imports: [], needs: { items: [], packages: [] } };
    case "chart": {
      const text = chartElement(part.item, indent, mdx ? undefined : part.size);
      const target = part.item.targets[0];
      if (!text || !target) return null;
      return { text, imports: [{ name: exportOf(part.item), spec: (file) => specFor(file, target) }], needs: { items: [part.item.name], packages: [] } };
    }
    case "poll":
      return { text: pollElement(part.question, part.options, instance), imports: [{ name: "Plugin", spec: ENGINE }], needs: { items: [], packages: [ENGINE, POLL] } };
    case "image": {
      if (!image) return null;
      const size = fittedSize(part.width, part.height);
      const text = `<Image src={${image.name}} alt=${attrString(part.alt ?? "")} width={${size.width}} height={${size.height}} />`;
      const imports: PartImport[] = image.imported ? [] : [{ name: image.name, spec: (file) => specFor(file, part.path), isDefault: true }];
      // MDX slides get Image from the deck's MDX components; code imports it.
      if (!mdx) imports.push({ name: "Image", spec: COMPONENTS });
      return { text, imports, needs: { items: [], packages: mdx ? [] : [COMPONENTS] } };
    }
  }
}

/** The new slide's file for a part, with `__NAME__` for its component's name. */
function slideText(part: InsertPart, instance: string | null): { text: string; suffix: string; hint: string; needs: { items: string[]; packages: string[] } } | null {
  switch (part.kind) {
    case "text":
      return {
        suffix: "text",
        hint: "newText",
        needs: { items: [], packages: [COMPONENTS] },
        text: `import { BulletsSlide } from "${COMPONENTS}";\n\nexport default function __NAME__() {\n  return <BulletsSlide title="New slide" bullets={["New text"]} />;\n}\n`,
      };
    case "quote":
      return {
        suffix: "quote",
        hint: "newQuote",
        needs: { items: [], packages: [COMPONENTS] },
        text: `import { QuoteSlide } from "${COMPONENTS}";\n\nexport default function __NAME__() {\n  return <QuoteSlide quote="A quote" attribution="Who said it" />;\n}\n`,
      };
    case "chart": {
      const chart = chartElement(part.item, "      ", part.size);
      const target = part.item.targets[0];
      if (!chart || !target) return null;
      return {
        suffix: "chart",
        hint: "newChart",
        needs: { items: [part.item.name], packages: [COMPONENTS] },
        text: `import { ChartSlide } from "${COMPONENTS}";\nimport { ${exportOf(part.item)} } from "__CHART__";\n\nexport default function __NAME__() {\n  return (\n    <ChartSlide title="New chart">\n      ${chart}\n    </ChartSlide>\n  );\n}\n`,
      };
    }
    case "poll":
      return {
        suffix: "poll",
        hint: "newPoll",
        needs: { items: [], packages: [ENGINE, POLL] },
        text: `import { Plugin } from "${ENGINE}";\n\nexport default function __NAME__() {\n  return (\n    <div className="flex h-full w-full items-center justify-center">\n      ${pollElement(part.question, part.options, instance)}\n    </div>\n  );\n}\n`,
      };
    case "image": {
      const name = importNameFor(part.path);
      return {
        suffix: "image",
        hint: "newImage",
        needs: { items: [], packages: [COMPONENTS] },
        text: `import { ImageSlide } from "${COMPONENTS}";\nimport ${name} from "__IMAGE__";\n\nexport default function __NAME__() {\n  return <ImageSlide image={{ src: ${name}, alt: ${quoteString(part.alt ?? "")} }} />;\n}\n`,
      };
    }
  }
}

/** The binding a new slide file imports a picture under. */
function importNameFor(path: string): string {
  return freeBinding("ImageSlide", imageSlug(path.slice(path.lastIndexOf("/") + 1))) ?? "picture";
}

function checkPart(part: InsertPart): boolean {
  if (part.kind === "image") {
    return IMAGE_PATH.test(part.path) && Number.isSafeInteger(part.width) && Number.isSafeInteger(part.height) && part.width > 0 && part.height > 0 && (part.alt === undefined || (typeof part.alt === "string" && part.alt.length <= 300));
  }
  if (part.kind !== "poll") return true;
  const q = part.question.trim();
  const opts = part.options.map((o) => o.trim()).filter(Boolean);
  return q.length > 0 && q.length <= 300 && opts.length >= 2 && opts.length <= MAX_POLL_OPTIONS && opts.every((o) => o.length <= 120);
}

/** Plan inserting a part on slide `ctx.slide`. */
export function planInsert(ctx: InsertContext, part: InsertPart): InsertPlanned {
  if (!checkPart(part)) return refuse("invalid", part.kind === "image" ? INSERT_WORDS.image : INSERT_WORDS.poll);
  if (part.kind === "poll") part = { ...part, question: part.question.trim(), options: part.options.map((o) => o.trim()).filter(Boolean) };
  const where = insertWhere(ctx, part.kind);
  if (where.where === null) return refuse("from-code", where.why);
  if (where.where === "place" && part.kind === "image") return planImagePlace(ctx, part);
  const instance = part.kind === "poll" ? pollInstance(ctx) : null;
  const entryChanges: Splice[] = [];
  const packages = new Set<string>();
  if (part.kind === "poll") {
    const src = ctx.read(ctx.entry);
    const s = src === null ? null : pollEntrySplices(src);
    if (!s) return refuse("from-code", INSERT_WORDS.entry);
    entryChanges.push(...s);
  }

  if (where.where === "new-slide") {
    const t = slideText(part, instance);
    if (!t) return refuse("invalid", INSERT_WORDS.invalid);
    const planned = planAddSlide(ctx, ctx.slide, t.suffix, t.hint, t.text);
    if (!planned.ok) return planned;
    const changes = planned.changes.map((c) => {
      if (!("create" in c)) return c;
      if (part.kind === "chart") return { file: c.file, create: c.create.replace("__CHART__", specFor(c.file, part.item.targets[0]!)) };
      if (part.kind === "image") return { file: c.file, create: c.create.replace("__IMAGE__", specFor(c.file, part.path)) };
      return c;
    });
    for (const p of t.needs.packages) packages.add(p);
    const all = mergeEntry(changes, ctx.entry, entryChanges, ctx);
    if (!all) return refuse("invalid", INSERT_WORDS.invalid);
    return { ok: true, changes: all, focus: planned.focus, needs: { items: t.needs.items, packages: [...packages] } };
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
    const block = ctx.after && ctx.after.file === file ? mdxBlocks(src).find((b) => b.from === ctx.after!.from && b.to === ctx.after!.to && b.kind !== "esm") : undefined;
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
function planImagePlace(ctx: InsertContext, part: Extract<InsertPart, { kind: "image" }>): InsertPlanned {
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
function mergeEntry(changes: FileChange[], entry: string, extra: Splice[], ctx: InsertContext): FileChange[] | null {
  if (extra.length === 0) return changes;
  const i = changes.findIndex((c) => c.file === entry && "splices" in c);
  const base = i < 0 ? [] : (changes[i] as { file: string; splices: Splice[] }).splices;
  const sorted = orderedSplices(mergeSamePlace([...base, ...extra]));
  if (!sorted || !splicesFit(ctx.read(entry) ?? "", sorted)) return null;
  return i < 0 ? [...changes, { file: entry, splices: sorted }] : changes.map((x, k) => (k === i ? { file: entry, splices: sorted } : x));
}
