import type { ComponentType, ReactNode } from "react";
import type { SlideTransition } from "./transitions";

// A slide is either a bare component, or a module namespace with optional
// `notes` (MDX: `export const notes = ...`; TSX: `export const notes`), an
// optional per-slide `transition` override (`export const transition = "slide"`)
// and optional `backdropProps`, handed to the deck's backdrop wherever it is drawn
// behind this slide (`export const backdropProps = { scene: "file" }`).
export type SlideModule =
  | ComponentType
  | { default: ComponentType; notes?: ReactNode; transition?: SlideTransition; backdropProps?: object };

// In the deck's slide list, a slide can be wrapped as `{ slide: Intro, skip: true }`:
// it stays in the deck (the overview shows it dimmed, a jump to its number still
// reaches it) but presenting steps over it, so the audience does not see it.
export type SlideInput = SlideModule | { slide: SlideModule; skip?: boolean };

export type NormalizedSlide = {
  Component: ComponentType;
  notes?: ReactNode;
  transition?: SlideTransition;
  backdropProps?: object;
  /** Left out when presenting: next and previous step over it. */
  skip: boolean;
};

function normalizeModule(s: SlideModule, skip: boolean): NormalizedSlide {
  return typeof s === "function"
    ? { Component: s, skip }
    : { Component: s.default, notes: s.notes, transition: s.transition, backdropProps: s.backdropProps, skip };
}

export function normalizeSlides(slides: SlideInput[]): NormalizedSlide[] {
  return slides.map((s) =>
    typeof s !== "function" && !("default" in s) && "slide" in s ? normalizeModule(s.slide, s.skip === true) : normalizeModule(s as SlideModule, false),
  );
}

/** Which slides presenting steps over, by index. A deck whose every slide is
 *  marked skipped presents them all: there would be nothing to show otherwise. */
export function skippedSlides(slides: readonly { skip: boolean }[]): boolean[] {
  const flags = slides.map((s) => s.skip);
  return flags.every(Boolean) ? flags.map(() => false) : flags;
}

/** The next slide presenting shows after `index` (dir 1) or before it (dir -1),
 *  or null when there is none that way. */
export function shownNeighbor(skipped: readonly boolean[], index: number, dir: 1 | -1): number | null {
  for (let i = index + dir; i >= 0 && i < skipped.length; i += dir) if (!skipped[i]) return i;
  return null;
}

/** The first and the last slide presenting shows (0 for an empty deck). */
export function firstShown(skipped: readonly boolean[]): number {
  const i = skipped.indexOf(false);
  return i < 0 ? 0 : i;
}
export function lastShown(skipped: readonly boolean[]): number {
  const i = skipped.lastIndexOf(false);
  return i < 0 ? Math.max(0, skipped.length - 1) : i;
}
