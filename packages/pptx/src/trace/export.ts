// The tracing at export: for each walked slide of TSX or JSX, its literals, the deck built
// in memory with them marked and the slide read in the browser as the walk reads it, and the
// trace of every text box; then, once the file is written and read back, each item's print,
// kept in the manifest beside the slide's source. A slide that cannot be traced still gets
// a trace (its items' prints and why its words are not traced), so an import can say what
// changed on it.

import type { SlideModel } from "../model";
import type { SlideRenderer } from "../source/model";
import { walkSlides } from "../walk/capture";
import type { Capture, WalkNode } from "../walk/types";
import { normalize, traceBoxes, type BoxTrace, type SlideWhy } from "./boxes";
import { printsOf, TRACE_VERSION, type SlideTrace, type Tracer } from "./format";
import { findLiterals, markSource, traceable, type Literal } from "./tsx";

/** A walked slide as the export drew it: what the tracing needs. */
export interface TraceTarget {
  /** 0-based index in the deck. */
  index: number;
  id: string;
  /** The slide's file (deck-relative) and its text, when the deck has them. */
  source?: { file: string; text: string };
  nodes: WalkNode[];
  capture: Capture;
}

/** A walked slide's words traced to its literals, before the file's items are read back. */
export interface Traced {
  tracer: Tracer;
  untraced?: SlideWhy;
  /** The marked build's first line of failure, for a tool's report. */
  detail?: string;
  lits: Literal[];
  boxes: BoxTrace[];
  /** The slide as the marked build showed it (for a tool's report; not kept in the file). */
  marked?: Capture;
}

/** Builds the deck in memory with some files read as other text: its page. */
export type MarkedBuild = (dir: string, overrides: ReadonlyMap<string, string>) => Promise<string>;

/** The deck's own build, loaded only when a slide is traced. */
const deckBuild: MarkedBuild = async (dir, overrides) => (await import("@liebstoeckel/build")).buildDeckWith(dir, { overrides });

/** Trace the walked slides of the deck in `dir`. Never throws for one slide: a slide that
 *  cannot be traced says why. */
export async function traceWalked(dir: string, renderer: SlideRenderer, targets: readonly TraceTarget[], opts: { build?: MarkedBuild } = {}): Promise<Map<string, Traced>> {
  const out = new Map<string, Traced>();
  const lits = new Map<string, Literal[]>();
  for (const t of targets) {
    if (!t.source) out.set(t.id, { tracer: "none", untraced: "no-source", lits: [], boxes: [] });
    else if (/\.mdx?$/i.test(t.source.file)) out.set(t.id, { tracer: "none", untraced: "mdx", lits: [], boxes: [] });
    else if (!traceable(t.source.file)) out.set(t.id, { tracer: "none", untraced: "not-code", lits: [], boxes: [] });
    else {
      let found: Literal[] = [];
      try {
        found = await findLiterals(t.source.text, t.source.file);
      } catch (e) {
        out.set(t.id, { tracer: "none", untraced: "build", detail: firstLine(e), lits: [], boxes: [] });
        continue;
      }
      if (!found.length) out.set(t.id, { tracer: "tsx-literals", untraced: "no-literal", lits: [], boxes: [] });
      else lits.set(t.id, found);
    }
  }
  const toMark = targets.filter((t) => lits.has(t.id));
  const marked = new Map<number, Capture>();
  const failed = new Map<number, string>();
  if (toMark.length) {
    try {
      const html = await (opts.build ?? deckBuild)(dir, new Map(toMark.map((t) => [t.source!.file, markSource(t.source!.text, lits.get(t.id)!)])));
      const walked = await walkSlides(renderer, toMark.map((t) => t.index), { plan: () => [], html, onError: (i, e) => failed.set(i, firstLine(e)) });
      for (const [i, w] of walked) marked.set(i, w.capture);
    } catch (e) {
      for (const t of toMark) failed.set(t.index, firstLine(e));
    }
  }
  for (const t of toMark) {
    const l = lits.get(t.id)!;
    const m = marked.get(t.index);
    if (!m) out.set(t.id, { tracer: "tsx-literals", untraced: "build", detail: failed.get(t.index) ?? "the marked build did not show the slide", lits: l, boxes: [] });
    else out.set(t.id, { tracer: "tsx-literals", lits: l, boxes: traceBoxes(t.nodes, t.capture, m, l), marked: m });
  }
  return out;
}

const firstLine = (e: unknown): string => (e instanceof Error ? e.message : String(e)).split("\n")[0]!.slice(0, 200);

/** The trace the file keeps for a walked slide: its items as read back from the written
 *  file, each text box with the stretches of its words where the words read back as the
 *  walk wrote them. */
export function finishTrace(traced: Traced, written: SlideModel): SlideTrace {
  const boxes = new Map(traced.boxes.map((b) => [b.item, b]));
  const items = [...printsOf(written)].map(([id, p]) => {
    const box = boxes.get(id);
    const segs = box && p.text !== undefined && normalize(box.text) === normalize(p.text) ? box.segs : undefined;
    return { id, ...p, ...(segs ? { segs } : {}) };
  });
  return { version: TRACE_VERSION, tracer: traced.tracer, ...(traced.untraced ? { untraced: traced.untraced } : {}), lits: traced.untraced === "build" ? [] : traced.lits, items };
}
