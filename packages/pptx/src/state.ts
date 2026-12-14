// What a slide was when it left: one short hash per piece of it (the slide's own settings,
// each part, each item, a carried slide's picture), kept in the deck manifest of an
// exported file. An import into the deck the file came from compares three states per
// piece (the export's, the file's now, the deck's now) to tell which side changed what:
// only the file changed it, take it; only the deck changed it, keep it; both changed it
// differently, a conflict. The hashes are untrusted like the rest of the manifest: a forged
// one can only make an import see a change or refuse with a conflict.

import { createHash } from "node:crypto";
import type { Paragraph, PartValue, SlideModel } from "./model";

/** Whether a value is a part a carried element reaches (`CarriedFile`): parts may reach each
 *  other, and several may reach one. */
const isPart = (v: object): boolean => (v as { data?: unknown }).data instanceof Uint8Array && Array.isArray((v as { rels?: unknown }).rels) && typeof (v as { contentType?: unknown }).contentType === "string";

/** A value as text with its keys in a fixed order and its bytes as their digest. A carried
 *  part is written out where it is first reached and named by its number after that, so
 *  parts that reach each other end and a shared one is written once. */
export function stable(v: unknown, parts: Map<object, number> = new Map()): string {
  if (v instanceof Uint8Array) return JSON.stringify({ $bytes: createHash("sha256").update(v).digest("hex") });
  if (Array.isArray(v)) return `[${v.map((x) => stable(x, parts)).join(",")}]`;
  if (v && typeof v === "object") {
    if (isPart(v)) {
      const n = parts.get(v);
      if (n !== undefined) return JSON.stringify({ $part: n });
      parts.set(v, parts.size);
    }
    const entries = Object.entries(v as Record<string, unknown>)
      .filter(([, x]) => x !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, x]) => `${JSON.stringify(k)}:${stable(x, parts)}`).join(",")}}`;
  }
  return JSON.stringify(v ?? null);
}

/** A short hash of a value of the model. */
export const stateHash = (v: unknown): string => createHash("sha256").update(stable(v)).digest("hex").slice(0, 32);

/** Paragraphs with neighbouring runs of the same marks joined: another application may
 *  split or join them without changing what they say. */
function merged(paras: readonly Paragraph[]): Paragraph[] {
  return paras.map((p) => {
    const runs: Paragraph["runs"] = [];
    for (const r of p.runs) {
      const last = runs[runs.length - 1];
      if (last && stable(last.marks) === stable(r.marks)) runs[runs.length - 1] = { ...last, text: last.text + r.text };
      else if (r.text) runs.push(r);
    }
    return { ...p, runs };
  });
}

/** The pieces of a slide by key: `slide` (its layout, hidden, notes, background and
 *  transition),
 *  `part:<name>`, `item:<id>`, and `carried` (a carried slide's picture). */
export function slidePieces(s: SlideModel): Map<string, unknown> {
  const out = new Map<string, unknown>();
  out.set("slide", { layout: s.layout, hidden: s.hidden, notes: s.notes, background: s.background ?? null, transition: s.transition?.kind ?? null });
  // A part's offset is measured on the drawn slide, not written in the deck: a deck read
  // without drawing it must not look changed.
  for (const p of s.parts) {
    const { offset: _measured, ...piece } = p as PartValue & { offset?: number };
    out.set(`part:${p.part}`, "paragraphs" in piece.content ? { ...piece, content: { paragraphs: merged(piece.content.paragraphs) } } : piece);
  }
  for (const i of s.items) out.set(`item:${i.id}`, i.kind === "text" ? { ...i, paragraphs: merged(i.paragraphs) } : i);
  // A picture of the whole slide that a file moved or resized carries its place too.
  if (s.carried) out.set("carried", { picture: s.carried.picture?.data ?? null, frame: s.carried.frame });
  return out;
}

/** The hashes of a slide's pieces. */
export function slideState(s: SlideModel): Map<string, string> {
  return new Map([...slidePieces(s)].map(([k, v]) => [k, stateHash(v)]));
}

/** A piece key as the manifest holds it: `slide`, `carried`, `part:` or `item:` and an id. */
export const STATE_KEY = /^(?:slide|carried|(?:part|item):[A-Za-z0-9][A-Za-z0-9_.-]{0,95})$/;
