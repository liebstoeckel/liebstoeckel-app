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
// picture's record. This module says where a part goes and what it is written as;
// the change itself is an op of the document model (model/insert.ts). Pure and
// browser-safe.

import { canAddSlideAfter, type EntryContext } from "./entry";
import { canAddFirstSlide } from "./model/entry";
import { scanCode, type JsxElement } from "./jsx-scan";
import { literalText, quoteString } from "./literal-value";
import { specFor, type CatalogEntry } from "./components";
import { attrString, fittedSize, freeBinding, imageSlug } from "./image";
import { layoutElement } from "./rich";
import { attrOf } from "./jsx-scan";
import { galleryLayouts, layoutHint, layoutSlideText, layoutSuffix } from "./model/new-slide";

export type InsertPart =
  | { kind: "text" }
  | { kind: "quote" }
  | { kind: "chart"; item: CatalogEntry; size?: { width: number; height: number } }
  | { kind: "poll"; question: string; options: string[] }
  /** A picture stored with the deck: its deck path (`assets/counter.webp`) and pixel size. */
  | { kind: "image"; path: string; width: number; height: number; alt?: string }
  /** A new slide made from a layout of the components (always on a new slide), with the
   *  chart a chart layout holds. */
  | { kind: "layout"; layout: string; chart?: CatalogEntry; size?: { width: number; height: number } };

export interface InsertContext extends EntryContext {
  /** The slide on the stage, by index. */
  slide: number;
  /** An MDX block selected on the stage: the part goes after it. */
  after?: { file: string; from: number; to: number } | null;
}

/** `place`: a layout slide's empty image place takes the picture. */
export type InsertWhere = { where: "slide" } | { where: "place" } | { where: "new-slide" } | { where: null; why: string };

export const INSERT_WORDS = {
  code: "This slide is built in code, so a part cannot be placed on it by hand, and the deck's main file does not list it plainly. Ask the assistant.",
  name: "This slide already uses that name for something else. Ask the assistant.",
  entry: "The deck's main file does not show its <Present> plainly, so the poll cannot be switched on by hand. Ask the assistant.",
  poll: "A poll needs a question and at least two options.",
  stale: "The slide changed since this was shown. Try again in a moment.",
  invalid: "This part cannot be inserted by hand. Ask the assistant.",
  image: "This is not a picture of the deck. Add the file again.",
  after: "This slide is built in code in the deck's main file, so a new slide cannot go after it by hand. Choose another slide, or ask the assistant.",
  layout: "This layout cannot be added by hand. Ask the assistant.",
} as const;

/** Layouts with an image place a picture can go into while it is empty. */
const IMAGE_PLACES = new Set(["TitleSlide", "ImageSlide"]);

/** A picture's deck path as Insert takes it: a relative path to an image file. */
const IMAGE_PATH = /^(?!.*\.\.)(?!\/)[A-Za-z0-9_][A-Za-z0-9_./-]{0,200}\.(webp|png|jpe?g|gif)$/i;

/** The layout element of a TSX slide whose image place is empty, or null. */
export function emptyImagePlace(file: string, src: string): ReturnType<typeof layoutElement> {
  if (!/\.(tsx|jsx)$/.test(file)) return null;
  const found = layoutElement(file, src);
  if (!found || !IMAGE_PLACES.has(found.layout) || attrOf(found.el, "image")) return null;
  // Only a layout element whose attributes are all named (no spread that could set it).
  if (found.el.attrs.some((a) => a.name === null)) return null;
  return found;
}

export const COMPONENTS = "@liebstoeckel/components";
const ENGINE = "@liebstoeckel/engine";
export const POLL = "@liebstoeckel/plugin-poll";
export const MAX_POLL_OPTIONS = 8;

export const exportOf = (item: CatalogEntry) => (item.exports ?? "").split(",")[0]!.trim();

/** The element a TSX slide's default export returns, when it returns one directly. */
export function rootElement(src: string): JsxElement | null {
  const m = /export\s+default\s+(?:async\s+)?function\b|export\s+default\s*\(/.exec(src);
  if (!m) return null;
  const top = scanCode(src);
  if (!top) return null;
  return [...top].sort((a, b) => a.from - b.from).find((e) => e.from > m.index) ?? null;
}

/** Where a part would go on slide `ctx.slide` (a picture may take a layout's image place). */
export function insertWhere(ctx: InsertContext, kind?: InsertPart["kind"]): InsertWhere {
  // A layout is a slide of its own, after this one (slide -1: at the start of the list,
  // the first slide of a deck that has none, or none named plainly).
  if (kind === "layout" && ctx.slide === -1) return canAddFirstSlide(ctx) ? { where: "new-slide" } : { where: null, why: INSERT_WORDS.after };
  if (kind === "layout") return canAddSlideAfter(ctx, ctx.slide) ? { where: "new-slide" } : { where: null, why: INSERT_WORDS.after };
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

export function chartElement(item: CatalogEntry, indent: string, size?: { width: number; height: number }): string | null {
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

export type PartImport = { name: string; spec: string | ((file: string) => string); isDefault?: boolean };

/** The text for a part placed on a slide, and the imports it needs. */
export function partText(part: InsertPart, mdx: boolean, indent: string, instance: string | null, image?: { name: string; imported: boolean }): { text: string; imports: PartImport[]; needs: { items: string[]; packages: string[] } } | null {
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
    case "layout":
      return null;
  }
}

/** The new slide's file for a part, with `__NAME__` for its component's name. */
export function slideText(part: InsertPart, instance: string | null): { text: string; suffix: string; hint: string; needs: { items: string[]; packages: string[] } } | null {
  switch (part.kind) {
    case "layout": {
      const item = part.chart;
      const target = item?.targets[0];
      const element = item ? chartElement(item, "      ", part.size) : null;
      if (item && (!element || !target)) return null;
      const text = layoutSlideText(part.layout, item && element ? { element, name: exportOf(item) } : null);
      if (!text) return null;
      return { suffix: layoutSuffix(part.layout), hint: layoutHint(part.layout), needs: { items: item ? [item.name] : [], packages: [COMPONENTS] }, text };
    }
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

export function checkPart(part: InsertPart): boolean {
  if (part.kind === "layout") {
    const g = galleryLayouts().find((l) => l.layout === part.layout);
    return !!g && g.chart === !!part.chart && (!part.chart || (!!part.chart.propsSchema && part.chart.targets.length > 0));
  }
  if (part.kind === "image") {
    return IMAGE_PATH.test(part.path) && Number.isSafeInteger(part.width) && Number.isSafeInteger(part.height) && part.width > 0 && part.height > 0 && (part.alt === undefined || (typeof part.alt === "string" && part.alt.length <= 300));
  }
  if (part.kind !== "poll") return true;
  const q = part.question.trim();
  const opts = part.options.map((o) => o.trim()).filter(Boolean);
  return q.length > 0 && q.length <= 300 && opts.length >= 2 && opts.length <= MAX_POLL_OPTIONS && opts.every((o) => o.length <= 120);
}
