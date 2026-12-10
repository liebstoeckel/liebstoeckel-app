// A deck folder as the deck model: each slide becomes one of its layouts (placeholders with
// the slide's values), a slide drawn from its free layer alone, or, when anything on it is
// outside the core, a picture of the slide with its source kept in the manifest. The brand
// becomes the theme, the backdrop the master's background, section slides start sections,
// skipped slides are hidden, notes go to the notes pages. Pictures (a carried slide, the
// backdrop) come from a renderer the caller hands in (the PNG export, headless Chromium); a
// deck without carried slides and with the default backdrop needs none.

import { createHash } from "node:crypto";
import { liebstoeckel as defaultTheme } from "@liebstoeckel/theme";
import type { DeckModel, Item, LayoutModel, Picture, SectionModel, SlideModel } from "../model";
import { BLANK_LAYOUT } from "../model";
import { slideIdOfFile } from "../ids";
import type { CarriedEntry, CarriedReason, ReportSlide, ReportWarning } from "../report";
import { brandModel } from "./brand";
import { slideTransition, type DeckSource, type SourceSlide } from "./deck";
import { transitionOfDeck } from "../animation";
import { layerItems, layerOnlySlide, layoutLayer } from "./layer";
import { readKeptDeck, restoreKept } from "../carried";
import { layoutModel, layoutSlide, partOffsets } from "./layouts";
import { notesText } from "./text";
import { walkSlides, type WalkedSlide } from "../walk/capture";
import { MAX_STEPS, SELF_CHECK_THRESHOLD, selfCheck, type LoopOptions } from "../walk/check";
import { RULES } from "../walk/rules";
import { drawnSlide, walkable, walkReport } from "../walk/export";
import { planSlide } from "../walk/plan";
import { describeTitle, titleElement, titleOf, wordsUnder } from "../walk/structure";
import { traceWalked, type MarkedBuild, type TraceTarget, type Traced } from "../trace/export";

/** What a renderer draws for one slide: the slide as it shows, and the backdrop alone; and
 *  where it measures the slide's layout parts. */
export interface RenderRequest {
  /** 0-based slide of the deck. */
  index: number;
  slide: boolean;
  backdrop: boolean;
  /** Measure the places of the slide's layout parts. */
  parts?: boolean;
}
export interface Rendered {
  slide?: Uint8Array;
  backdrop?: Uint8Array;
  /** Each layout part's place on the slide, in canvas pixels (top and height), by the part
   *  name the layouts mark their elements with (`kicker`, `title`, `list`, `left`). */
  parts?: Record<string, { y: number; h: number }>;
}

/** A slide shown in the browser, handed to a visitor: functions run in the page (each one
 *  self-contained, it is sent as source), pictures of the viewport or a part of it at device
 *  scale 2, and two ways to wait: real time, or the page's own frozen clock. */
export interface SlidePage {
  evaluate<A, R>(fn: (arg: A) => R, arg?: A): Promise<Awaited<R>>;
  /** A PNG; `clip` in CSS pixels of the 1280x720 viewport, `transparent` leaves out the ground. */
  screenshot(opts?: { clip?: { x: number; y: number; width: number; height: number }; transparent?: boolean }): Promise<Uint8Array>;
  wait(ms: number): Promise<void>;
  advance(ms: number): Promise<void>;
}

/** Draws slides of the deck as 1280x720 PNGs (the PNG export does, in headless Chromium). */
export interface SlideRenderer {
  render(requests: readonly RenderRequest[]): Promise<Map<number, Rendered>>;
  /** How many slides the deck shows (for a deck whose slide list cannot be read). */
  count(): Promise<number>;
  /** Show each slide (0-based) in turn, once it is ready, and hand it to `fn`; one browser
   *  per call. `html`: draw another build of the deck instead. Without it, slides drawn by
   *  their own code leave as pictures. */
  visit?(indices: readonly number[], fn: (index: number, page: SlidePage) => Promise<void>, opts?: { html?: string }): Promise<void>;
}

/** A slide as the export plans it, before any picture is drawn. */
interface Planned {
  source: SourceSlide;
  model: SlideModel;
  report: ReportSlide;
  /** The slide is carried: it needs its picture. */
  needsPicture: boolean;
  /** Its backdrop differs from the deck's (its own `backdropProps` on a backdrop of the deck's own). */
  ownBackdrop: boolean;
}

/** Why code on a slide keeps it out of the core: the closed reason codes. */
export function reasonOfCode(src: string): { reason: CarriedReason; detail: string } {
  if (/<Plugin\b/.test(src) || /@liebstoeckel\/plugin-/.test(src)) return { reason: "plugin", detail: "a live plugin; its offline picture is in the file" };
  if (/@liebstoeckel\/engine\/code|<CodeMagic\b|<AnimatedCode\b/.test(src)) return { reason: "animated-code", detail: "code that animates between steps" };
  if (/<Magic\b|from\s+["']motion(\/react)?["']|layoutId=/.test(src)) return { reason: "motion", detail: "motion the file format has no equivalent for" };
  return { reason: "custom-component", detail: "drawn by the slide's own code" };
}

const sha256hex = (text: string) => createHash("sha256").update(text).digest("hex");

/** The slide's id from its file (`slides/03-bullets.tsx` is `03-bullets`), unique in the deck. */
function idsOf(slides: readonly SourceSlide[]): string[] {
  const taken = new Set<string>();
  return slides.map((s) => {
    const base = (s.file ? slideIdOfFile(s.file) : null) ?? `slide-${s.index + 1}`;
    let id = base;
    for (let n = 2; taken.has(id); n++) id = `${base}-${n}`.slice(0, 64);
    taken.add(id);
    return id;
  });
}

function carry(source: SourceSlide, id: string, n: number, title: string, entries: CarriedEntry[], hidden: boolean): Pick<Planned, "model" | "report" | "needsPicture"> {
  const why = entries.map((e) => `${e.part === "slide" ? "" : `${e.part}: `}${e.detail}`).join("; ");
  return {
    model: {
      id,
      layout: null,
      parts: [],
      items: [],
      hidden,
      notes: source.text ? notesText(source.text) : "",
      carried: { picture: null, why, ...(source.text && source.file ? { source: { file: source.file, sha256: sha256hex(source.text), text: source.text } } : {}) },
    },
    report: { n, id, title, became: "picture", hidden, carried: entries },
    needsPicture: true,
  };
}

function plan(deck: DeckSource): Planned[] {
  const ids = idsOf(deck.slides);
  return deck.slides.map((s, i): Planned => {
    const id = ids[i]!;
    const n = i + 1;
    const hidden = s.skip;
    const ownBackdrop = deck.backdrop === "custom" && !!s.text && /export\s+const\s+backdropProps\b/.test(s.text);
    const out = (p: Pick<Planned, "model" | "report" | "needsPicture">): Planned => ({ source: s, ownBackdrop, ...p });
    if (!s.file || s.text === null) return out(carry(s, id, n, "", [{ part: "slide", reason: "custom-component", detail: "the deck's entry builds its slide list in code" }], hidden));
    const src = s.text;
    if (s.file.endsWith(".mdx") || s.file.endsWith(".md")) {
      const code = reasonOfCode(src);
      return out(carry(s, id, n, "", [{ part: "slide", reason: code.reason === "custom-component" ? "custom-component" : code.reason, detail: code.reason === "custom-component" ? "an MDX slide" : code.detail }], hidden));
    }
    const notes = notesText(src);
    const layout = layoutSlide(deck.dir, s.file, src);
    if (layout) {
      const layer = layoutLayer(s.file, src);
      const entries: CarriedEntry[] = layout.problems.map((p) => ({ part: p.part, reason: p.kind === "code" || p.kind === "custom-component" ? "custom-component" : (`unsupported-element:${p.kind}` as CarriedReason), detail: p.detail }));
      let items: Item[] = [];
      if ("why" in layer) entries.push({ part: "layer", reason: "custom-component", detail: layer.why });
      else {
        const read = layerItems(deck.dir, layer);
        items = read.items;
        for (const p of read.problems) entries.push({ part: p.id, reason: `unsupported-element:${p.kind}`, detail: p.detail });
      }
      if (entries.length) return out(carry(s, id, n, layout.title, entries, hidden));
      const became = layout.layout === "SectionSlide" ? "section" : (`layout:${layout.layout}` as const);
      return out({
        model: { id, layout: layout.layout, parts: layout.parts, items, hidden, notes },
        report: { n, id, title: layout.title, became, hidden, carried: [] },
        needsPicture: false,
      });
    }
    const free = layerOnlySlide(s.file, src);
    if (free) {
      const read = layerItems(deck.dir, free);
      if (read.problems.length) return out(carry(s, id, n, "", read.problems.map((p) => ({ part: p.id, reason: `unsupported-element:${p.kind}` as CarriedReason, detail: p.detail })), hidden));
      return out({ model: { id, layout: null, parts: [], items: read.items, hidden, notes }, report: { n, id, title: "", became: "free", hidden, carried: [] }, needsPicture: false });
    }
    const code = reasonOfCode(src);
    return out(carry(s, id, n, "", [{ part: "slide", reason: code.reason, detail: code.detail }], hidden));
  });
}

/** Sections: a section slide starts one named after its title; slides before the first
 *  are in a section named after the deck, since a file's sections hold every slide. A deck
 *  imported from a file whose sections no section slide starts keeps the file's own. */
function sectionsOf(deck: DeckSource, planned: readonly Planned[], kept: readonly SectionModel[] = []): SectionModel[] {
  if (kept.length) return keptSections(planned, kept);
  if (!planned.some((p) => p.report.became === "section")) return [];
  const out: SectionModel[] = [];
  for (const p of planned) {
    if (p.report.became === "section" || out.length === 0) out.push({ name: (p.report.became === "section" ? p.report.title : deck.title) || `Section ${out.length + 1}`, slides: [] });
    out[out.length - 1]!.slides.push(p.model.id);
  }
  return out;
}

/** The sections an imported file had (no section slide starts them), over the deck's slides
 *  as they are now, in their order: a slide added since joins the section of the slide
 *  before it, a slide removed leaves its section, a section left without slides goes, and
 *  slides moved apart make a section of each run (a file's sections hold runs of slides). */
function keptSections(planned: readonly Planned[], kept: readonly SectionModel[]): SectionModel[] {
  if (!kept.length) return [];
  const of = new Map<string, number>();
  kept.forEach((s, k) => s.slides.forEach((id) => of.has(id) || of.set(id, k)));
  const out: Array<SectionModel & { k: number }> = [];
  let at = 0;
  for (const p of planned) {
    at = of.get(p.model.id) ?? at;
    const last = out[out.length - 1];
    if (last?.k === at) last.slides.push(p.model.id);
    else out.push({ k: at, name: kept[at]!.name, slides: [p.model.id] });
  }
  return out.map(({ k: _k, ...s }) => s);
}

export interface ModelResult {
  deck: DeckModel;
  slides: ReportSlide[];
  warnings: ReportWarning[];
  /** Whether a renderer was needed and used. */
  rendered: boolean;
  /** Per walked slide (by id): where its words come from in its code, for the file's trace. */
  traces?: Map<string, Traced>;
}

/** How slides drawn by their own code are walked. */
export interface WalkSettings {
  /** The rules and the measure after the walk's plan: by default the package's rules and the
   *  self-check in the export's Chromium; null for the plan alone. */
  loop?: LoopOptions | null;
  /** Called with each walked slide, in the page it was walked in, with the reasons it would
   *  be carried for as a picture (for tools that measure the walk). */
  onSlide?(index: number, walked: WalkedSlide, page: SlidePage, reasons: CarriedReason[]): Promise<void> | void;
}

/** The export's loop: the package's rules, then the self-check. */
export const exportLoop = (): LoopOptions => ({ rules: RULES, measure: selfCheck(), threshold: SELF_CHECK_THRESHOLD, maxSteps: MAX_STEPS });

const pct = (v: number): string => `${(v * 100).toFixed(1)}%`;

/** Thrown when the deck needs pictures and no renderer can draw them. */
export class RendererMissing extends Error {
  constructor(readonly slides: number[]) {
    super(slides.length ? `slide${slides.length === 1 ? "" : "s"} ${slides.join(", ")} must be carried as pictures, and no Chromium was found to draw them` : "the deck's slide list is built in code, so its slides must be drawn to be carried as pictures, and no Chromium was found to draw them");
  }
}

const png = (data: Uint8Array): Picture => ({ contentType: "image/png", data });
const sameBytes = (a: Uint8Array, b: Uint8Array): boolean => a.length === b.length && a.every((v, i) => v === b[i]);

/** The deck model of a deck folder. `only`: the 0-based slides to keep (`--slides`). */
export async function deckModel(deck: DeckSource, opts: { renderer?: SlideRenderer | null; only?: readonly number[]; walk?: boolean | WalkSettings; markedBuild?: MarkedBuild } = {}): Promise<ModelResult> {
  const warnings: ReportWarning[] = [];
  const theme = deck.brand.theme ?? defaultTheme;
  if (!deck.brand.theme) warnings.push({ code: "brand-unknown", message: `the brand "${deck.brand.name}" was not found; the file uses the ${defaultTheme.name} brand` });
  const kept = readKeptDeck(deck.dir);
  // Link colours an imported file's theme gave its links, kept beside the deck's brand.
  const brand = { ...brandModel(theme), ...(kept.links ? { links: kept.links } : {}) };

  // A slide list built in code: the slides are known only by drawing the deck.
  if (!deck.listed) {
    if (!opts.renderer) throw new RendererMissing([]);
    const n = await opts.renderer.count();
    deck = { ...deck, slides: Array.from({ length: n }, (_, index) => ({ index, file: null, text: null, uses: [], skip: false })) };
  }
  const all = plan(deck);
  const keep = opts.only ? new Set(opts.only) : null;
  const planned = keep ? all.filter((p) => keep.has(p.source.index)) : all;

  // Transitions: the slide's own, else the deck's, else the engine's default fade. One the
  // file cannot hold is left out (the slide cuts in) and said once for the deck's, once per
  // slide for a slide's own.
  const deckWide = transitionOfDeck(deck.transition);
  if (deckWide.dropped && planned.some((p) => !(p.source.text && slideTransition(p.source.text)))) warnings.push({ code: "dropped", message: `the deck's transition is left out: ${deckWide.dropped}; the slides cut in` });
  for (const p of planned) {
    const own = p.source.text ? slideTransition(p.source.text) : null;
    const t = own ? transitionOfDeck(own) : deckWide;
    if (t.model) p.model.transition = t.model;
    if (own && t.dropped) warnings.push({ code: "dropped", slide: p.report.n, message: `the slide's transition is left out: ${t.dropped}; it cuts in` });
  }

  // Slides drawn by their own code leave as what the browser draws (walked), where the
  // renderer can show them: the rules and the self-check turn what would draw differently
  // into pictures of single elements. One that cannot be walked, or that the self-check cannot
  // bring under its threshold, is the whole slide as one picture.
  let traces: Map<string, Traced> | undefined;
  if (opts.walk && opts.renderer?.visit) {
    const settings: WalkSettings = opts.walk === true ? {} : opts.walk;
    const loop = settings.loop === undefined ? exportLoop() : settings.loop;
    const targets = planned.filter((p) => p.needsPicture && p.model.carried && walkable(p.report.carried));
    if (targets.length) {
      const drawn: TraceTarget[] = [];
      const failed = new Map<number, string>();
      const onSlide = settings.onSlide;
      const reasons = new Map(targets.map((p) => [p.source.index, p.report.carried.map((c) => c.reason)]));
      const walked = await walkSlides(opts.renderer, targets.map((p) => p.source.index), { plan: planSlide, loop, ...(onSlide ? { onSlide: (i: number, w: WalkedSlide, page: SlidePage) => onSlide(i, w, page, reasons.get(i) ?? []) } : {}), onError: (index, e) => failed.set(index, e.message.split("\n")[0] ?? "") });
      for (const p of targets) {
        const w = walked.get(p.source.index);
        if (!w || w.loop?.floor) {
          const why = w?.loop?.floor ? `the export's own check still found ${pct(w.loop.ratio)} of it drawn differently after ${w.loop.steps.length} picture${w.loop.steps.length === 1 ? "" : "s"}` : failed.get(p.source.index);
          p.report.carried = [{ part: "slide", reason: "walk-floor", detail: `it could not be drawn as text and shapes${why ? ` (${why})` : ""}, so it is one picture` }];
          // The whole slide's picture holds its title: its alternative text says the words.
          const title = w ? titleElement(w.capture) : null;
          if (w && title !== null && p.model.carried) {
            p.model.carried.alt = wordsUnder(w.capture, title);
            p.report.outline = { title: "title-pictured" };
          } else if (w) p.report.outline = { title: "no-title" };
          continue;
        }
        // The slide's title becomes its title placeholder; a title drawn in a picture is that
        // picture's alternative text.
        const t = titleOf(w.nodes, w.capture);
        const nodes = t.code === "title-pictured" ? describeTitle(t.nodes, t.picture, t.words) : t.nodes.slice();
        p.model = drawnSlide(p.model, nodes, brand);
        p.report = { ...p.report, became: "drawn", carried: [], walk: walkReport(nodes, w.capture, brand, w.initial), outline: t.code === "placeholder" ? { title: t.code, item: t.item } : { title: t.code } };
        p.needsPicture = false;
        drawn.push({ index: p.source.index, id: p.model.id, ...(p.source.file && p.source.text !== null ? { source: { file: p.source.file, text: p.source.text } } : {}), nodes, capture: w.capture });
      }
      // Where each drawn slide's words come from in its code, so an edit can go back.
      if (drawn.length) traces = await traceWalked(deck.dir, opts.renderer, drawn, opts.markedBuild ? { build: opts.markedBuild } : {});
    }
  }

  // Pictures: every carried slide, the backdrop once (unless it is the brand's ground
  // alone), and the backdrop of each slide that sets its own. A backdrop of the deck's own
  // is drawn behind every slide: it is handed the slide it is drawn behind, so it may change
  // from slide to slide without the slide saying so (a moon that climbs as the talk goes on).
  const custom = deck.backdrop === "custom";
  const requests = new Map<number, RenderRequest>();
  for (const p of planned) {
    if (p.needsPicture) requests.set(p.source.index, { index: p.source.index, slide: true, backdrop: false });
    if (p.ownBackdrop || custom) requests.set(p.source.index, { ...(requests.get(p.source.index) ?? { index: p.source.index, slide: false }), backdrop: true });
  }
  const masterSlide = planned.find((p) => !p.ownBackdrop)?.source.index ?? planned[0]?.source.index ?? 0;
  if (deck.backdrop !== "none" && planned.length) requests.set(masterSlide, { ...(requests.get(masterSlide) ?? { index: masterSlide, slide: false }), backdrop: true });

  // With a renderer, every layout slide's parts are measured: the layouts centre their
  // column, so how high a part sits depends on the slide's text (see partOffsets).
  const measuring = !!opts.renderer && planned.some((p) => p.model.layout && !p.model.carried);
  if (measuring) for (const p of planned) if (p.model.layout && !p.model.carried) requests.set(p.source.index, { ...(requests.get(p.source.index) ?? { index: p.source.index, slide: false, backdrop: false }), parts: true });

  const needsSlides = planned.filter((p) => p.needsPicture).map((p) => p.report.n);
  let pictures = new Map<number, Rendered>();
  if (requests.size && opts.renderer) pictures = await opts.renderer.render([...requests.values()].sort((a, b) => a.index - b.index));
  else if (needsSlides.length) throw new RendererMissing(needsSlides);
  for (const p of planned) {
    const measured = pictures.get(p.source.index)?.parts;
    if (p.model.layout && measured) partOffsets(p.model.layout, p.model.parts, measured);
  }

  for (const p of planned) {
    const got = pictures.get(p.source.index);
    if (p.needsPicture && p.model.carried) {
      if (got?.slide) p.model.carried.picture = png(got.slide);
      else {
        p.model.carried.picture = null;
        p.report.carried.push({ part: "slide", reason: "no-renderer", detail: "its picture could not be drawn" });
      }
    }
    if (p.ownBackdrop && got?.backdrop) p.model.background = { picture: png(got.backdrop) };
  }
  const backdropPic = pictures.get(masterSlide)?.backdrop;
  // A slide whose backdrop came out other than the master's carries its own; the slides it
  // matches keep inheriting the master's.
  if (custom && backdropPic) {
    for (const p of planned) {
      const own = pictures.get(p.source.index)?.backdrop;
      if (p.ownBackdrop || p.source.index === masterSlide || !own || sameBytes(own, backdropPic)) continue;
      p.ownBackdrop = true;
      p.model.background = { picture: png(own) };
    }
  }
  if (deck.backdrop !== "none" && !backdropPic) warnings.push({ code: "backdrop-flat", message: "the backdrop could not be drawn without Chromium; the slides show the brand's ground colour instead" });

  // Parts an import kept (an element outside the core, a transition) go back in place.
  for (const p of planned) {
    if (p.model.carried) continue;
    p.model = restoreKept(deck.dir, p.model);
    for (const it of p.model.items) {
      if (it.kind !== "carried") continue;
      const kind = /^<([\w.-]+:)?([\w.-]+)/.exec(it.part?.xml ?? "")?.[2]?.toLowerCase() ?? "element";
      p.report.carried.push({ part: it.id, reason: `unsupported-element:${kind}`, detail: `${it.why || "an element outside the core"}, kept from the file it was imported from` });
    }
  }

  const used = [...new Set(planned.map((p) => p.model.layout).filter((l): l is string => !!l))];
  const layouts: LayoutModel[] = used.flatMap((l) => layoutModel(l, theme, planned.filter((p) => p.model.layout === l).map((p) => p.model)) ?? []);
  const model: DeckModel = {
    id: slideIdOfFile(`${deck.dir.split(/[\\/]/).pop() ?? "deck"}.x`) ?? "deck",
    title: deck.title,
    brand,
    backdrop: { color: { rgb: brand.bg }, ...(backdropPic ? { picture: png(backdropPic) } : {}) },
    layouts: layouts.filter((l) => l.name !== BLANK_LAYOUT),
    slides: planned.map((p) => p.model),
    sections: sectionsOf(deck, planned, kept.sections),
    ...(kept.tableStyles ? { tableStyles: kept.tableStyles } : {}),
  };
  return { deck: model, slides: planned.map((p, k) => ({ ...p.report, n: keep ? k + 1 : p.report.n })), warnings, rendered: [...pictures.values()].some((r) => r.slide || r.backdrop), ...(traces ? { traces } : {}) };
}
