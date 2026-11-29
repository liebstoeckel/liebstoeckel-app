// The texts of a layout slide that still say what the layout starts them with: the
// schema's placeholder words a new slide from the gallery is written with ("Title",
// "First point", a column's "One side"), the words a new item of a list starts as
// ("New point", "New figure"), and the words an added text starts with. An editor
// shows those dimmed while editing, and Present names the slides that still hold one,
// so a deck is not presented with them by mistake. A text that equals them is taken
// for one, whether a person typed it or not: the words are the layout's, not the
// talk's. Pure and browser-safe.

import { LAYOUT_SCHEMA, layoutLists, plainText, type LayoutField } from "@liebstoeckel/components/markup";
import { readSlide, type SlideDoc } from "./read";
import { startWords } from "./add-text";

/** A text of the slide that still holds its layout's words: its part, and the words. */
export interface Placeholder {
  path: string;
  text: string;
}

type Defaults = Map<string, Set<string>>;

const add = (m: Defaults, path: string, v: unknown) => {
  if (typeof v !== "string" || !v.trim()) return;
  const words = plainText(v);
  if (!m.has(path)) m.set(path, new Set());
  m.get(path)!.add(words);
};

/** An item's words at its path: its text (a string, or its shorthand field) and its
 *  fields that are parts of their own. */
function itemDefaults(m: Defaults, f: Extract<LayoutField, { kind: "list" }>, path: string, v: unknown) {
  if (typeof v === "string") return add(m, path, v);
  if (!v || typeof v !== "object" || f.item.kind !== "object") return;
  const o = v as Record<string, unknown>;
  if (f.shorthand) add(m, path, o[f.shorthand]);
  for (const [k, g] of Object.entries(f.item.fields)) if (k !== f.shorthand && g.part) add(m, `${path}.${g.part}`, o[k]);
}

/** A field's words at its path, from the schema's placeholder for it. */
function fieldDefaults(m: Defaults, f: LayoutField, path: string, v: unknown) {
  if (v === undefined) return;
  if (f.kind === "text") return add(m, path, v);
  if (f.kind === "list" && Array.isArray(v)) return v.forEach((item, i) => itemDefaults(m, f, `${path}.${i}`, item));
  if (f.kind === "object" && v && typeof v === "object" && !Array.isArray(v)) {
    for (const [k, g] of Object.entries(f.fields)) {
      const p = `${path}.${g.kind === "list" ? g.part : (g.part ?? k)}`;
      fieldDefaults(m, g, p, (v as Record<string, unknown>)[k]);
    }
  }
}

const cache = new Map<string, { at: Defaults; anyItem: Map<string, Defaults> }>();

/** A layout's words by path: what each text starts with, and per list what any of its
 *  new items starts with (by the piece of the item, "" for its own text). */
export function layoutDefaults(layout: string): { at: Defaults; anyItem: Map<string, Defaults> } | null {
  if (!Object.hasOwn(LAYOUT_SCHEMA, layout)) return null;
  const hit = cache.get(layout);
  if (hit) return hit;
  const at: Defaults = new Map();
  for (const [k, f] of Object.entries(LAYOUT_SCHEMA[layout]!.props)) {
    const path = f.kind === "list" ? f.part : (f.part ?? k);
    fieldDefaults(at, f, path, f.placeholder);
    // An added text's first words.
    if (f.kind === "text" && !f.required && f.part && f.placeholder === undefined) add(at, path, startWords(layout, k));
  }
  const anyItem = new Map<string, Defaults>();
  for (const l of layoutLists(layout)) {
    const m: Defaults = new Map();
    const f = { kind: "list", item: l.item, shorthand: l.shorthand ?? undefined } as unknown as Extract<LayoutField, { kind: "list" }>;
    itemDefaults(m, f, "", l.newItem);
    // Keyed by the piece: "" for the item's own text, ".label" for a figure's label.
    anyItem.set(l.part, m);
  }
  const out = { at, anyItem };
  cache.set(layout, out);
  return out;
}

const ITEM = /^(.+)\.(0|[1-9]\d?)(\.[a-z]{1,20})?$/;

/** The texts of a slide that still hold their layout's words, in the layout's order. */
export function placeholdersOf(doc: SlideDoc): Placeholder[] {
  const d = layoutDefaults(doc.layout);
  if (!d) return [];
  const out: Placeholder[] = [];
  for (const n of doc.nodes) {
    if (n.why || !n.range) continue;
    const raw = n.kind === "item" ? (n.text?.value ?? null) : n.kind === "text" && typeof n.value === "string" ? n.value : null;
    if (raw === null) continue;
    const words = plainText(raw);
    if (!words.trim()) continue;
    let hit = d.at.get(n.path)?.has(words) === true;
    if (!hit) {
      const m = ITEM.exec(n.path);
      const list = m ? d.anyItem.get(m[1]!) : undefined;
      if (m && list) hit = list.get(m[3] ?? "")?.has(words) === true;
    }
    if (hit) out.push({ path: n.path, text: words });
  }
  return out;
}

/** The texts of a slide file that still hold their layout's words (none for a slide
 *  that is no layout). */
export function slidePlaceholders(file: string, src: string): Placeholder[] {
  const doc = readSlide(file, src);
  return doc ? placeholdersOf(doc) : [];
}

/** The first placeholder words a slide still holds, as Present names them (a short
 *  excerpt), or null. */
export function placeholderWords(file: string, src: string): string | null {
  const p = slidePlaceholders(file, src)[0];
  if (!p) return null;
  return p.text.length > 40 ? `${p.text.slice(0, 37)}...` : p.text;
}

/** The slides that still hold their layouts' words, as Present names them before it
 *  starts: each slide's number (from 0) and its first such words. A slide presenting
 *  skips is left out. */
export function deckPlaceholders(files: readonly (string | null)[], read: (file: string) => string | null, skipped: readonly boolean[] = []): Array<{ slide: number; words: string }> {
  const out: Array<{ slide: number; words: string }> = [];
  files.forEach((file, slide) => {
    if (!file || skipped[slide]) return;
    const src = read(file);
    const words = src === null ? null : placeholderWords(file, src);
    if (words) out.push({ slide, words });
  });
  return out;
}

/** One slide's line in Present's check: `Slide 7 still says "First point".` */
export const placeholderLine = (p: { slide: number; words: string }): string => `Slide ${p.slide + 1} still says "${p.words}".`;
