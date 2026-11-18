// What planning a change on a slide's document model gives: checked splices and
// what is selected afterwards, or a refusal with its reason in words. Shared by the
// op planners. Pure and browser-safe.

import { orderedSplices, splicesFit, type Splice } from "../splice";

/** What is selected after a change: the path, and the text to type into, with the
 *  text the page should find there before it opens it (it may still show the slide
 *  from before the change for a moment). */
export interface OpSelection {
  path: string;
  text?: { from: number; to: number; expect: string };
  /** Where an MDX block or list item is afterwards (its range in the changed file), so
   *  the page, which names them by their stamps, can select it. */
  at?: { kind: "block" | "item"; from: number; to: number };
}

/** `stale`: the text is not what the page showed any more (someone else changed it). */
export type OpRefusal = "not-layout" | "unknown" | "code" | "bounds" | "invalid" | "stale" | "no-marks";

/** `once`: words worth saying the first time only (a key that does nothing on this
 *  slide, pressed again). */
export type OpPlanned = { ok: true; splices: Splice[]; selection: OpSelection | null } | { ok: false; code: OpRefusal; words: string; once?: boolean };

export const OP_WORDS = {
  notLayout: "Only the slides the assistant writes from a layout take this by hand.",
  unknown: "This slide does not have that any more. Select it again.",
  invalid: "That change does not fit this slide.",
  children: "This column shows content of its own, not bullets. Ask the assistant to change it.",
  kind: "What is on the clipboard does not fit in this list.",
} as const;

export const refuse = (code: OpRefusal, words: string): OpPlanned => ({ ok: false, code, words });

/** Splices sorted and checked against the text, or the refusal that they do not fit. */
export function finish(src: string, splices: Splice[], selection: OpSelection | null): OpPlanned {
  if (splices.length === 0) return { ok: true, splices: [], selection };
  const sorted = orderedSplices(splices);
  if (!sorted || !splicesFit(src, sorted)) return refuse("invalid", OP_WORDS.invalid);
  return { ok: true, splices: sorted, selection };
}
