// The trace of a walked slide as the file keeps it: an `<lst:trace>` element inside the
// slide's `<lst:carried walk="1">` in the deck manifest, beside the slide's source. It holds
// what an import needs to bring an edit of the slide's words back into its code: which
// tracer read the source, each literal (its kind, its place as UTF-16 offsets and its
// words), and per item of the slide as written its id, short hashes of where it sits and how
// it looks, its words, and for a text box which stretch of its words comes from which
// literal. Nothing in it is executable, and like the rest of the manifest it is untrusted
// on the way in: read with limits, and checked against the deck's own source before any
// patch (see the import).
//
//   <lst:trace version="1" tracer="tsx-literals">
//     <lst:lit n="0" kind="jsx-text" start="812" end="842">"A strong quarter, at a glance."</lst:lit>
//     <lst:item id="walk.t2" geom="0f3c..." look="9a1e..." segs="0,30,0">"A strong quarter, at a glance."</lst:item>
//   </lst:trace>
//
// An MDX slide's trace (`tracer="mdx-spans"`) holds the spans of its Markdown in the same
// elements, as literals of kind `mdx-text`: each text node whose source is its words
// verbatim, with its place in the file as the deck's MDX compile gives it.
//
// Strings are JSON inside the element, so every character survives the XML. A trace of
// another version, or one that does not read, leaves the slide untraced; the import then
// reports the file's changes to it and keeps its source.

import { createHash } from "node:crypto";
import type { CarriedRel, Item, SlideModel } from "../model";
import { itemId } from "../ids";
import { stateHash } from "../state";
import { attr, esc, kids, parseXml, textOf, type XmlEl } from "../xml";
import type { Seg } from "./boxes";
import type { Literal, LiteralKind } from "./tsx";

/** The trace format this package writes and reads. */
export const TRACE_VERSION = 1;

/** How a slide's words were traced: the literals of its TSX or JSX code, the spans of its
 *  MDX, or not at all. */
export type Tracer = "tsx-literals" | "mdx-spans" | "none";

/** One item of a walked slide as written: hashes of its place and its look, its words, and
 *  for a text box the stretches of its words. */
export interface TraceItem {
  id: string;
  geom: string;
  look: string;
  text?: string;
  segs?: Seg[];
}

export interface SlideTrace {
  version: typeof TRACE_VERSION;
  tracer: Tracer;
  /** Why the slide's words were not traced, when they were not (a code: `not-code`,
   *  `no-source`, `build`, `no-literal`; `mdx` in a file exported before MDX was traced). */
  untraced?: string;
  lits: Literal[];
  items: TraceItem[];
}

// Limits on what a file may make the reader hold.
const LITS_MAX = 5000;
const ITEMS_MAX = 5000;
const SEGS_MAX = 2000;
const STRING_MAX = 100_000;
const OFFSET_MAX = 4 * 2 ** 20;
const KINDS = new Set<LiteralKind>(["jsx-text", "jsx-attr", "string", "template", "mdx-text"]);
const TRACERS = new Set<Tracer>(["tsx-literals", "mdx-spans", "none"]);
const HASH = /^[0-9a-f]{32}$/;

const str = (s: string): string => esc(JSON.stringify(s));
const segsAttr = (segs: readonly Seg[]): string => segs.map((s) => s.join(",")).join(";");

/** The trace as its manifest element. */
export function traceXml(t: SlideTrace): string {
  const lits = t.lits.map((l) => `<lst:lit n="${l.n}" kind="${l.kind}" start="${l.start}" end="${l.end}">${str(l.value)}</lst:lit>`).join("");
  const items = t.items.map((i) => `<lst:item id="${esc(i.id)}" geom="${i.geom}" look="${i.look}"${i.segs ? ` segs="${segsAttr(i.segs)}"` : ""}>${i.text !== undefined ? str(i.text) : ""}</lst:item>`).join("");
  return `<lst:trace version="${TRACE_VERSION}" tracer="${t.tracer}"${t.untraced ? ` untraced="${esc(t.untraced)}"` : ""}>${lits}${items}</lst:trace>`;
}

class Unreadable extends Error {}

const int = (v: string | undefined, max: number): number => {
  if (v === undefined || !/^-?\d{1,9}$/.test(v)) throw new Unreadable("a number that does not read");
  const n = Number(v);
  if (n < -1 || n > max) throw new Unreadable("a number out of range");
  return n;
};

const json = (el: XmlEl): string => {
  const raw = textOf(el);
  if (raw.length > STRING_MAX * 6) throw new Unreadable("a string too long");
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch {
    throw new Unreadable("a string that does not read");
  }
  if (typeof v !== "string" || v.length > STRING_MAX) throw new Unreadable("a string that does not read");
  return v;
};

/** A trace element read with limits: the trace, or why it is not one this package reads. */
export function readTrace(el: XmlEl): SlideTrace | { problem: string } {
  if (attr(el, "version") !== String(TRACE_VERSION)) return { problem: `a trace of version ${JSON.stringify((attr(el, "version") ?? "").slice(0, 20))}, not ${TRACE_VERSION}` };
  try {
    const tracer = attr(el, "tracer") as Tracer;
    if (!TRACERS.has(tracer)) throw new Unreadable("an unknown tracer");
    const untraced = attr(el, "untraced");
    if (untraced !== undefined && !/^[a-z][a-z-]{0,30}$/.test(untraced)) throw new Unreadable("an unknown reason");
    const litEls = kids(el, "lst:lit");
    const itemEls = kids(el, "lst:item");
    if (litEls.length > LITS_MAX || itemEls.length > ITEMS_MAX) throw new Unreadable("more entries than a trace holds");
    const lits: Literal[] = litEls.map((l, i) => {
      const kind = attr(l, "kind") as LiteralKind;
      if (!KINDS.has(kind)) throw new Unreadable("a literal of an unknown kind");
      const n = int(attr(l, "n"), LITS_MAX);
      if (n !== i) throw new Unreadable("literals out of order");
      const start = int(attr(l, "start"), OFFSET_MAX);
      const end = int(attr(l, "end"), OFFSET_MAX);
      if (start < 0 || end < start) throw new Unreadable("a literal's place that does not read");
      return { n, kind, start, end, value: json(l) };
    });
    const seen = new Set<string>();
    const items: TraceItem[] = itemEls.map((it) => {
      const id = itemId(attr(it, "id"));
      if (!id || seen.has(id)) throw new Unreadable("an item without an id of its own");
      seen.add(id);
      const geom = attr(it, "geom") ?? "";
      const look = attr(it, "look") ?? "";
      if (!HASH.test(geom) || !HASH.test(look)) throw new Unreadable("an item's hashes that do not read");
      const out: TraceItem = { id, geom, look };
      if (textOf(it) !== "") out.text = json(it);
      const s = attr(it, "segs");
      if (s !== undefined) {
        const parts = s ? s.split(";") : [];
        if (parts.length > SEGS_MAX) throw new Unreadable("more stretches than a trace holds");
        out.segs = parts.map((p) => {
          const [a, b, c] = p.split(",");
          const seg: Seg = [int(a, STRING_MAX), int(b, STRING_MAX), int(c, LITS_MAX)];
          if (seg[0] < 0 || seg[1] < seg[0]) throw new Unreadable("a stretch that does not read");
          return seg;
        });
      }
      return out;
    });
    return { version: TRACE_VERSION, tracer, ...(untraced ? { untraced } : {}), lits, items };
  } catch (e) {
    if (e instanceof Unreadable) return { problem: e.message };
    throw e;
  }
}

// ---- prints: an item as the file holds it ----

/** An item's place, look and words as a reader reads them: what a trace records at export
 *  (from a reading of the written file) and an import compares with the file it is handed. */
export interface Print {
  geom: string;
  look: string;
  text?: string;
}

const short = (v: unknown): string => stateHash(v);

/** Paragraphs as words, one per line. */
const wordsOf = (paras: ReadonlyArray<{ runs: ReadonlyArray<{ text: string }> }>): string => paras.map((p) => p.runs.map((r) => r.text).join("")).join("\n");

/** Paragraphs without their words: what their runs look like, neighbours of one look as one. */
const looksOf = (paras: ReadonlyArray<{ runs: ReadonlyArray<{ marks?: unknown }> } & Record<string, unknown>>): unknown =>
  paras.map(({ runs, ...p }) => ({ ...p, runs: runs.map((r) => JSON.stringify(r.marks ?? null)).filter((m, i, a) => i === 0 || m !== a[i - 1]) }));

/** A carried element's words: the text of its runs, a paragraph per line. */
/** A carried element's words: each paragraph's text, a line each. */
function xmlWords(root: XmlEl): string {
  const out: string[] = [];
  const visit = (el: XmlEl) => {
    if (el.name === "a:p") {
      const words: string[] = [];
      const inP = (x: XmlEl) => {
        for (const k of kids(x)) k.name === "a:t" ? words.push(textOf(k)) : inP(k);
      };
      inP(el);
      out.push(words.join(""));
      return;
    }
    for (const k of kids(el)) visit(k);
  };
  visit(root);
  while (out.length && out[out.length - 1] === "") out.pop();
  return out.join("\n");
}

/** A carried element's look: its XML read as a tree (so another writer's spelling of the same
 *  XML, `<a:p/>` or `<a:p></a:p>`, is the same look), without its place (the first transform),
 *  its words, the shape ids a writer numbers anew, an attribute a writer adds at the value
 *  it means when absent (a picture fill turning with its shape), or the relationship ids
 *  (each stands for what it points at, a picture by its bytes). */
function xmlLook(root: XmlEl, rels: readonly CarriedRel[]): string {
  const target = new Map(rels.map((r) => [r.id, "part" in r.target ? createHash("sha256").update(r.target.part.data).digest("hex") : "slide" in r.target ? `slide:${r.target.slide}` : `external:${r.target.external}`]));
  let placed = false;
  const canon = (el: XmlEl): unknown => {
    const attrs = Object.entries(el.attrs)
      .filter(([k, v]) => !(k === "id" && el.name === "p:cNvPr") && !(k === "rotWithShape" && v === "1" && el.name.endsWith(":blipFill")))
      .map(([k, v]) => [k, /^r:(embed|id|link|pict)$/.test(k) ? (target.get(v) ?? "?") : v])
      .sort(([a], [b]) => (a! < b! ? -1 : a! > b! ? 1 : 0));
    const children: unknown[] = [];
    for (const k of el.children) {
      if (typeof k === "string") continue;
      if (!placed && (k.name === "a:xfrm" || k.name === "p:xfrm")) {
        placed = true;
        continue;
      }
      children.push(k.name === "a:t" ? ["a:t"] : canon(k));
    }
    return [el.name, attrs, children];
  };
  return short(canon(root));
}

const parsed = (xml: string): XmlEl | null => {
  try {
    return parseXml(xml);
  } catch {
    return null;
  }
};

/** The print of one item of a read slide. */
export function printOf(it: Item): Print {
  const geom = short({ frame: it.frame, rotate: it.rotate ?? 0 });
  // Neither its place, nor its group's or source's copy of the XML (they hold the words of
  // every member), nor the step it shows on are its look.
  const { id: _id, frame: _f, rotate: _r, source: _s, sourceOf: _so, group: _g, ...rest } = it;
  if (it.kind === "text") {
    const { paragraphs, ...look } = rest as Omit<typeof it, "id" | "frame">;
    return { geom, look: short({ ...look, paragraphs: looksOf(paragraphs as never) }), text: wordsOf(it.paragraphs) };
  }
  if (it.kind === "shape" && it.text) {
    const { text, ...look } = rest as Omit<typeof it, "id" | "frame">;
    return { geom, look: short({ ...look, text: { style: text!.style, paragraphs: looksOf(text!.paragraphs as never) } }), text: wordsOf(it.text.paragraphs) };
  }
  if (it.kind === "carried" && it.part) {
    const root = parsed(it.part.xml);
    if (!root) return { geom, look: short(it.part.xml) };
    const words = xmlWords(root);
    return { geom, look: xmlLook(root, it.part.rels), ...(words ? { text: words } : {}) };
  }
  return { geom, look: short(rest) };
}

/** The prints of a read slide's items, by item id. */
export function printsOf(slide: SlideModel): Map<string, Print> {
  return new Map(slide.items.map((it) => [it.id, printOf(it)]));
}
