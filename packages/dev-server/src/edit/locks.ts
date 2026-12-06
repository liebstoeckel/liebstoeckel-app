// Which parts of the slide on the stage cannot be changed by hand, and why, for the
// page's hover in Edit mode. The page names the parts it shows (`edit-survey`), each as
// a click on it would (`HitWhat`), once per render of the slide; the editor answers here
// with the locked ones by their place in that list and a closed reason key
// (`edit-locks`), so the pointer moving over the slide never asks the editor anything.
// Each part is judged by the same answer a click on it gets (answerHit): what a click
// refuses is locked, with the reason it gives. A slide behind its file is not locked
// (the page shows the usual outline until the next answer). One function for every
// host: the dashboard on the live document, the dev server on the files on disk, the
// browser preview's stand-in. Pure and browser-safe.

import { answerHit, type HitAnswer } from "./editor";
import type { LayoutContext } from "./layout";
import type { HitWhat } from "./messages";
import { SURVEY_MAX, type LockKey } from "./lock-words";

export { LOCK_KEYS, LOCK_WORDS, SURVEY_MAX, isLockKey, type LockKey } from "./lock-words";

/** A locked part: its place in the page's survey and why. */
export interface SlideLock {
  i: number;
  why: LockKey;
}

/** Why a click's answer leaves the part locked (null: it can be changed by hand, or the
 *  slide is behind its file, which says nothing yet). */
export function lockOf(what: HitWhat, a: HitAnswer): LockKey | null {
  if (a.ok) {
    // A block the editor cannot move or remove because code builds it (not one whose
    // file is only behind the slide: that one is an MDX file of the slide's).
    if (a.kind === "block" && !a.options && (what.kind === "block" || what.kind === "item") && !what.file.endsWith(".mdx")) return "blockInCode";
    return null;
  }
  const code = a.refusal.code;
  if (what.kind === "text") {
    if (code === "from-code") return "code";
    if (code === "not-on-slide") return "elsewhere";
    if (code === "ambiguous") return "shared";
    if (code === "invalid" || code === "too-much") return "invalid";
    return null;
  }
  if (what.kind === "sized") {
    // Found nowhere in the slide's file at the size it shows: drawn by code (the page's
    // survey follows each render, so a resize of its own is seen at its new size).
    if (code === "stale") return "chartInCode";
    if (code === "ambiguous") return "sameSize";
    if (code === "not-on-slide") return "partElsewhere";
    return "invalid";
  }
  if (code === "stale" || code === "no-marks") return null;
  if (code === "from-code") return "partInCode";
  if (code === "not-on-slide") return "partElsewhere";
  return "invalid";
}

/** The locked parts among those the page named (at most SURVEY_MAX; a null is a part the
 *  page named in a shape the editor does not read, and is left alone). */
export function slideLocks(ctx: LayoutContext, targets: ReadonlyArray<HitWhat | null>): SlideLock[] {
  const out: SlideLock[] = [];
  const n = Math.min(targets.length, SURVEY_MAX);
  for (let i = 0; i < n; i++) {
    const what = targets[i];
    if (!what) continue;
    const why = lockOf(what, answerHit(ctx, what));
    if (why) out.push({ i, why });
  }
  return out;
}
