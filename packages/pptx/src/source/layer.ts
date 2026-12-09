// The free layer into the model: text boxes, pictures, shapes and charts at their places on
// the 1280x720 canvas, in EMU, with the closed values the layer draws (looks, steps, tones,
// weights, radii) resolved to sizes and colours the way the components draw them.

import { LAYER_LOOKS, LAYER_SHAPES, revealOf, revealRanks, rotateOf, stepOf, stepPx, TABLE_VALIGNS, TABLE_WEIGHT_PX, tableOf, tableRowPx, TEXT_SHAPES, toneOf, type LayerLook, type LayerShapeKind, type TableVAlign, type TableWeight, type TextTone } from "@liebstoeckel/components/markup";
import { elementsOf, namedImports, readLiteral, readLayer, resolveSpec, type Lit } from "@liebstoeckel/dev-server/edit";
import type { Color, Item, Paragraph, TableModel, TextStyle } from "../model";
import { normalizeTable } from "../table";
import { pxToEmu } from "../emu";
import { chartKindOfItem, chartKindOfModule, chartModel } from "./charts";
import { deckPicture, placePicture } from "./pictures";
import { paragraphsOf, plain } from "./text";
import type { ChartKind } from "../model";

/** One item as the slide writes it: its plain fields, and the two bindings it may name. */
export interface RawItem {
  value: Record<string, unknown>;
  /** A picture's file (deck-relative), when `src` names an import of one. */
  src?: string | null;
  /** A chart's kind, when `chart` names one of the registry's native charts. */
  chart?: ChartKind | null;
}

/** Why an item stays outside the core, with its reason's element kind. */
export interface ItemProblem {
  id: string;
  kind: string;
  detail: string;
}

export const WEIGHT_PX = { thin: 2, regular: 4, bold: 8 } as const;
export const RADIUS_PX = { none: 0, soft: 12, round: 32 } as const;
export const TEXT_PX = 24;

/** The type of each look where the layout gives it (the components' defaults), with the
 *  line height and letter spacing the look's classes set: a file draws a line where its
 *  spacing puts it, so a title look set tight (0.98) sits higher than single spacing would. */
export const LOOK_STYLE: Readonly<Record<LayerLook, TextStyle>> = {
  kicker: { size: 13, font: "mono", caps: true, color: { tone: "accent" }, lineHeight: 1.5, tracking: 0.35 },
  title: { size: 56, font: "heading", bold: true, color: { tone: "text" }, lineHeight: 0.98, tracking: -0.02 },
  subtitle: { size: 24, font: "body", color: { tone: "muted" }, lineHeight: 1.625 },
  insight: { size: 20, font: "body", color: { tone: "muted" }, lineHeight: 1.625 },
  caption: { size: 18, font: "body", color: { tone: "muted" }, lineHeight: 1.556 },
  quote: { size: 48, font: "heading", color: { tone: "text" }, lineHeight: 1.15, tracking: -0.01 },
};

/** A text without a look: body type at the layer's own size and line height. */
export const PLAIN_STYLE: Readonly<TextStyle> = { size: TEXT_PX, font: "body", color: { tone: "text" }, lineHeight: 1.3 };

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const toneColor = (v: unknown): Color | null => {
  const t = toneOf(v);
  return t ? { tone: t } : null;
};
const px = (n: number) => pxToEmu(n);

/** The items of a slide that is only a `<Layer items={[...]}/>`: null when the slide is not
 *  one (anything else drawn, or items written in code). */
export function layerOnlySlide(file: string, src: string): RawItem[] | null {
  const els = elementsOf(file, src);
  if (!els || els.length === 0) return null;
  // Fragments around the layer are fine; any other element is not.
  const drawn = els.filter((e) => e.name !== "" && e.name !== "Fragment" && e.name !== "React.Fragment");
  // Elements inside the notes are words for the presenter, not the slide.
  const notesAt = /export\s+const\s+notes\b/.exec(src)?.index ?? -1;
  const defaultAt = /export\s+default\b/.exec(src)?.index ?? 0;
  const onSlide = drawn.filter((e) => !(notesAt >= 0 && e.from > notesAt && (defaultAt < notesAt || e.from < defaultAt)));
  if (onSlide.length !== 1 || onSlide[0]!.name !== "Layer") return null;
  if (!namedImports(src).some((b) => b.local === "Layer" && b.imported === "Layer" && b.spec === "@liebstoeckel/components")) return null;
  const el = onSlide[0]!;
  const a = el.attrs.find((x) => x.name === "items");
  if (!a?.value || src[a.value.from] !== "{" || el.attrs.some((x) => x.name === null)) return null;
  const lit = readLiteral(src, a.value.from + 1, a.value.to - 1, { idents: true });
  if (!lit || lit.kind !== "array") return null;
  const out: RawItem[] = [];
  for (const it of lit.items) {
    if (it.kind !== "object") return null;
    const raw: RawItem = { value: {} };
    for (const e of it.entries) {
      if (e.value.kind === "ident") {
        if (e.key === "src") raw.src = defaultImport(file, src, e.value.name);
        else if (e.key === "chart") raw.chart = namedChart(file, src, e.value.name);
        else return null;
        continue;
      }
      const v = plainOf(e.value);
      if (v === undefined) return null;
      raw.value[e.key] = v;
    }
    out.push(raw);
  }
  return out;
}

/** The free layer of a layout slide, read the way the hand editor reads it; a reason when
 *  the slide writes it in code. */
export function layoutLayer(file: string, src: string): RawItem[] | { why: string } {
  const doc = readLayer(file, src);
  if (!doc) return [];
  if ("why" in doc) return doc;
  return doc.items.map((e) => ({
    value: e.value,
    ...(e.src ? { src: "path" in e.src && e.src.path ? e.src.path : "ident" in e.src && e.src.ident ? defaultImport(file, src, e.src.ident) : null } : {}),
    ...(e.chart ? { chart: e.chart.item ? chartKindOfItem(e.chart.item) : namedChart(file, src, e.chart.ident) } : {}),
  }));
}

function plainOf(l: Lit): unknown {
  switch (l.kind) {
    case "string":
    case "number":
    case "boolean":
      return l.value;
    case "null":
      return null;
    case "array": {
      const items = l.items.map(plainOf);
      return items.some((x) => x === undefined) ? undefined : items;
    }
    case "object": {
      const out: Record<string, unknown> = {};
      for (const e of l.entries) {
        const v = plainOf(e.value);
        if (v === undefined) return undefined;
        out[e.key] = v;
      }
      return out;
    }
    default:
      return undefined;
  }
}

/** The deck file a default import binds (`import icon from "../assets/icon.png"`). */
export function defaultImport(file: string, src: string, name: string): string | null {
  const re = new RegExp(`^[ \\t]*import\\s+${name.replace(/\$/g, "\\$")}\\s+from\\s+(["'])([^"'\\n]+)\\1`, "m");
  const m = re.exec(src);
  return m ? resolveSpec(file, m[2]!) : null;
}

/** The native chart a named import binds, when it is a registry chart's own file. */
export function namedChart(file: string, src: string, name: string): ChartKind | null {
  const b = namedImports(src).find((x) => x.local === name);
  return b ? chartKindOfModule(resolveSpec(file, b.spec), b.imported) : null;
}

/** A text box's height when it states none: its lines at its size, each wrapped by an
 *  estimate of half an em per character (the file grows the box to its text anyway). */
export function textHeight(paras: readonly Paragraph[], size: number, w: number): number {
  const perLine = Math.max(1, Math.floor(w / (size * 0.5)));
  let lines = 0;
  for (const p of paras) lines += Math.max(1, Math.ceil(p.runs.map((r) => r.text).join("").length / perLine));
  return Math.ceil(lines * size * 1.3);
}

/** The model of the layer's items; the ones outside the core listed with why. */
export function layerItems(deckDir: string, raw: readonly RawItem[]): { items: Item[]; problems: ItemProblem[] } {
  const items: Item[] = [];
  const problems: ItemProblem[] = [];
  raw.forEach((r, k) => {
    const v = r.value;
    const id = `layer.${typeof v.id === "string" && /^[A-Za-z0-9][A-Za-z0-9-]{0,31}$/.test(v.id) ? v.id : `i${k + 1}`}`;
    const x = num(v.x) ?? 0;
    const y = num(v.y) ?? 0;
    const w = Math.max(1, num(v.w) ?? 1);
    const turn = rotateOf(v.rotate);
    const reveal = revealOf(v.reveal);
    const step = reveal !== null ? { reveal } : {};
    const behind = { ...(v.behind === true ? { behind: true } : {}), ...(turn !== null ? { rotate: turn } : {}), ...step };
    if (v.kind === "text") {
      if (typeof v.text !== "string") return;
      const look = typeof v.look === "string" && (LAYER_LOOKS as readonly string[]).includes(v.look) ? LOOK_STYLE[v.look as LayerLook] : null;
      const base = look?.size ?? TEXT_PX;
      const step = num(v.step);
      const style: TextStyle = { ...(look ?? PLAIN_STYLE) };
      if (step) style.size = stepPx(base, step);
      const tone = toneColor(v.tone);
      if (tone) style.color = tone;
      if (v.align === "start" || v.align === "center" || v.align === "end") style.align = v.align;
      if (v.bold === true) style.bold = true;
      if (v.italic === true) style.italic = true;
      const paragraphs = paragraphsOf(v.text);
      const h = num(v.h) ?? textHeight(paragraphs, style.size, w);
      items.push({ kind: "text", id, frame: { x: px(x), y: px(y), w: px(w), h: px(h) }, style, paragraphs, ...behind });
      return;
    }
    if (v.kind === "image") {
      const pic = r.src ? deckPicture(deckDir, r.src) : null;
      if (!pic || "unsupported" in pic) {
        problems.push({ id, kind: pic ? `${pic.unsupported}-picture` : "picture", detail: pic ? `an ${pic.unsupported.toUpperCase()} picture, which the file format does not hold` : "a picture that is not one of the deck's own files" });
        return;
      }
      const placed0 = { x: px(x), y: px(y), w: px(w), h: px(num(v.h) ?? 0) };
      if (!num(v.h)) {
        // Without a height a picture keeps its own proportions at its width.
        const dims = placePicture(pic, { ...placed0, h: placed0.w }, "contain");
        placed0.h = Math.round((dims.frame.h / dims.frame.w) * placed0.w) || placed0.w;
      }
      const fit = v.fit === "contain" ? "contain" : "cover";
      const placed = placePicture(pic, placed0, fit, typeof v.focus === "string" ? v.focus : undefined, num(v.zoom) ?? 1);
      items.push({ kind: "picture", id, frame: placed.frame, picture: pic, alt: typeof v.alt === "string" ? v.alt : "", ...(placed.crop ? { crop: placed.crop } : {}), ...behind });
      return;
    }
    if (v.kind === "shape") {
      const shape: LayerShapeKind = typeof v.shape === "string" && (LAYER_SHAPES as readonly string[]).includes(v.shape) ? (v.shape as LayerShapeKind) : "rect";
      const weight = WEIGHT_PX[(typeof v.weight === "string" && Object.hasOwn(WEIGHT_PX, v.weight) ? v.weight : "regular") as keyof typeof WEIGHT_PX];
      if (shape === "line" || shape === "arrow") {
        const stroke = v.stroke === "none" ? null : (toneColor(v.stroke) ?? { tone: "accent" as TextTone });
        items.push({ kind: "shape", id, shape, frame: { x: px(x), y: px(y), w: px(num(v.w) ?? 0), h: px(num(v.h) ?? 0) }, fill: null, stroke, weight, radius: 0, ...(v.behind === true ? { behind: true } : {}), ...step });
        return;
      }
      const fill = toneColor(v.fill);
      const stroke = v.stroke === "none" ? null : (toneColor(v.stroke) ?? (fill ? null : { tone: "accent" as TextTone }));
      const radius = shape === "rect" ? RADIUS_PX[(typeof v.radius === "string" && Object.hasOwn(RADIUS_PX, v.radius) ? v.radius : "none") as keyof typeof RADIUS_PX] : 0;
      // Words inside: body text, centred unless the item says otherwise.
      let text: { style: TextStyle; paragraphs: Paragraph[] } | undefined;
      if (typeof v.text === "string" && v.text && TEXT_SHAPES.includes(shape)) {
        const style: TextStyle = { ...PLAIN_STYLE, align: v.align === "start" || v.align === "end" ? v.align : "center" };
        const step = num(v.step);
        if (step) style.size = stepPx(TEXT_PX, step);
        const tone = toneColor(v.tone);
        if (tone) style.color = tone;
        text = { style, paragraphs: paragraphsOf(v.text) };
      }
      items.push({ kind: "shape", id, shape, frame: { x: px(x), y: px(y), w: px(w), h: px(num(v.h) ?? w) }, fill, stroke, weight: stroke ? weight : 0, radius, ...(text ? { text } : {}), ...behind });
      return;
    }
    if (v.kind === "chart") {
      const chart = r.chart ? chartModel(r.chart, v.data) : null;
      if (!chart) {
        problems.push({ id, kind: "chart", detail: r.chart ? "a chart whose rows are not the shape its kind takes" : "a chart that is not one of the registry's native charts" });
        return;
      }
      items.push({ kind: "chart", id, frame: { x: px(x), y: px(y), w: px(w), h: px(num(v.h) ?? Math.round(w * 0.7)) }, chart, ...behind });
      return;
    }
    if (v.kind === "table") {
      const table = tableModel(v, w);
      if (!table) {
        problems.push({ id, kind: "table", detail: "a table without a cell" });
        return;
      }
      const h = table.rows.reduce((a, r) => a + r.h, 0);
      items.push({ kind: "table", id, frame: { x: px(x), y: px(y), w: table.cols.reduce((a, c) => a + c, 0), h }, table, ...behind });
      return;
    }
    problems.push({ id, kind: typeof v.kind === "string" ? v.kind.slice(0, 20).replace(/[^a-z0-9-]/g, "") || "item" : "item", detail: `an item of a kind the file format does not draw` });
  });
  // Reveals as the steps they show on: the deck counts its numbers by their order.
  const rank = revealRanks(items.map((it) => it.reveal));
  for (const it of items) if (it.reveal !== undefined) it.reveal = rank.get(it.reveal)!;
  return { items, problems };
}

/** Lengths in EMU from shares of `total` canvas pixels, the last taking what rounding left. */
function emuShares(shares: readonly number[], total: number): number[] {
  const sum = shares.reduce((a, b) => a + b, 0) || 1;
  const all = px(total);
  const out = shares.map((v) => Math.round((v / sum) * all));
  out[out.length - 1]! += all - out.reduce((a, b) => a + b, 0);
  return out;
}

const fillTone = (v: unknown): Color | null => (v === "none" ? null : toneColor(v));

/** A table item's model: its cells resolved (each one's fill, its words' colour and side),
 *  in the one form both directions read (see table.ts). */
export function tableModel(v: Record<string, unknown>, w: number): TableModel | null {
  const t = tableOf(v.rows, v.cols, v.heights);
  if (!t) return null;
  const step = stepOf(v.step) ?? 0;
  const h = num(v.h) ?? t.rows.length * tableRowPx(step);
  const header = v.header === true;
  const fills = { head: fillTone(v.head), body: fillTone(v.fill), band: fillTone(v.band) };
  const band = !!fills.band;
  const cols = emuShares(t.cols, w);
  const heights = emuShares(t.heights, Math.max(1, h));
  const stroke = v.stroke === "none" ? null : (toneColor(v.stroke) ?? { tone: "muted" as TextTone });
  const weight = TABLE_WEIGHT_PX[(typeof v.weight === "string" && Object.hasOwn(TABLE_WEIGHT_PX, v.weight) ? v.weight : "hair") as TableWeight];
  const style: TextStyle = { size: stepPx(TEXT_PX, step), font: "body", color: toneColor(v.tone) ?? { tone: "text" }, lineHeight: 1.3 };
  if (v.align === "center" || v.align === "end") style.align = v.align;
  const valign = typeof v.valign === "string" && (TABLE_VALIGNS as readonly string[]).includes(v.valign) ? (v.valign as TableVAlign) : undefined;
  const model: TableModel = {
    cols,
    rows: t.rows.map((row, r) => ({
      h: heights[r]!,
      cells: row.map((cell) => {
        if (!cell) return null;
        const kind = header && r === 0 ? "head" : band && (r - (header ? 1 : 0)) % 2 === 0 ? "band" : "body";
        return {
          paragraphs: paragraphsOf(cell.text),
          ...(cell.span > 1 ? { span: cell.span } : {}),
          ...(cell.down > 1 ? { down: cell.down } : {}),
          fill: cell.fill ? fillTone(cell.fill) : fills[kind],
          ...(cell.tone ? { color: { tone: cell.tone } } : {}),
          ...(cell.align ? { align: cell.align } : {}),
          ...(cell.valign ? { valign: cell.valign } : {}),
        };
      }),
    })),
    header,
    band,
    fills,
    lines: { color: stroke, weight: stroke ? weight : TABLE_WEIGHT_PX.hair },
    style,
    ...(valign && valign !== "top" ? { valign } : {}),
  };
  return normalizeTable(model);
}

export { plain };
