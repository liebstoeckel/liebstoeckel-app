// Words as the browser set them, into paragraphs and runs: the text nodes of one block in
// document order, each with its style and the line each piece landed on. A run is a stretch
// of equally styled characters; where the browser wrapped a line, the run takes a line break
// (so the file breaks its lines where the slide does, whatever its own text engine would do);
// a `<br>` is a line break too, and so is a newline where white-space keeps it (pre,
// pre-wrap, break-spaces, pre-line). Whitespace collapses as CSS collapses it.

import type { Box, CapTextSeg, CapTextStyle, WalkRun } from "./types";
import { parseColor } from "./css";

/** One piece of a block's inline content, in document order. */
export type InlinePiece = { kind: "text"; segs: CapTextSeg[]; style: CapTextStyle; href?: string } | { kind: "br" };

/** Whether two boxes sit on one line: they overlap by at least half the shorter one's height. */
export function sameLine(a: Box, b: Box): boolean {
  const overlap = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  return overlap >= 0.5 * Math.min(a.h, b.h);
}

const BREAK = " "; // a line break while runs are built (never in the words themselves)

/** The block's runs, with line breaks (`\n`) where a `<br>` stands or the browser wrapped. */
export function runsOf(pieces: readonly InlinePiece[]): WalkRun[] {
  // Characters with their style, line breaks between them.
  const chars: Array<{ c: string; s: WalkRun | null; pre: boolean }> = [];
  let line: Box | null = null;
  for (const p of pieces) {
    if (p.kind === "br") {
      chars.push({ c: BREAK, s: null, pre: false });
      line = null;
      continue;
    }
    const style = runStyle(p.style, p.href);
    const pre = /^(pre|pre-wrap|break-spaces)$/.test(p.style.whiteSpace);
    const preLine = p.style.whiteSpace === "pre-line";
    for (const seg of p.segs) {
      if (seg.box && line && !sameLine(line, seg.box)) chars.push({ c: BREAK, s: null, pre: false });
      if (seg.box && (!line || !sameLine(line, seg.box))) line = seg.box;
      for (const ch of seg.text) {
        if ((pre || preLine) && ch === "\n") {
          // A hard line break, as a `<br>` is one: the line after it starts fresh, so the
          // next piece's new line box is not a wrap as well.
          chars.push({ c: BREAK, s: null, pre: false });
          line = null;
        } else chars.push({ c: style.caps || p.style.transform === "none" ? ch : transformed(ch, p.style.transform), s: style, pre });
      }
    }
  }
  // Collapse whitespace: a run of spaces is one, none at a line's start or end.
  const out: Array<{ c: string; s: WalkRun | null; pre: boolean }> = [];
  const loose = (x: { c: string; pre: boolean } | undefined) => !!x && x.c === " " && !x.pre;
  for (const ch of chars) {
    if (ch.c === BREAK) {
      while (loose(out[out.length - 1])) out.pop();
      out.push(ch);
      continue;
    }
    if (!ch.pre && /\s/.test(ch.c)) {
      const prev = out[out.length - 1];
      if (!prev || loose(prev) || prev.c === BREAK) continue;
      out.push({ c: " ", s: ch.s, pre: false });
      continue;
    }
    out.push(ch);
  }
  while (out.length && (loose(out[out.length - 1]) || out[out.length - 1]!.c === BREAK)) out.pop();
  // Runs of equal style; a break takes the style of the run before it.
  const runs: WalkRun[] = [];
  for (const ch of out) {
    const last = runs[runs.length - 1];
    if (ch.c === BREAK) {
      if (last) last.text += "\n";
      continue;
    }
    if (last && sameStyle(last, ch.s!)) last.text += ch.c;
    else runs.push({ ...ch.s!, text: ch.c });
  }
  return runs;
}

function transformed(ch: string, t: string): string {
  if (t === "uppercase") return ch.toUpperCase();
  if (t === "lowercase") return ch.toLowerCase();
  return ch;
}

/** A text style as a run's (words empty). */
export function runStyle(s: CapTextStyle, href?: string): WalkRun {
  const color = parseColor(s.color) ?? { hex: "000000", alpha: 1 };
  return {
    text: "",
    family: s.family,
    ...(s.generic ? { generic: s.generic } : {}),
    size: s.size,
    bold: s.weight >= 600,
    italic: s.italic,
    caps: s.transform === "uppercase",
    color: `#${color.hex}`,
    alpha: Math.round(color.alpha * s.opacity * 1000) / 1000,
    spacing: s.letterSpacing,
    underline: /underline/.test(s.decoration),
    strike: /line-through/.test(s.decoration),
    ...(href ? { href } : {}),
    ...(s.variation && s.variation !== "normal" ? { variation: s.variation } : {}),
  };
}

export function sameStyle(a: WalkRun, b: WalkRun): boolean {
  return a.family === b.family && a.generic === b.generic && a.size === b.size && a.bold === b.bold && a.italic === b.italic && a.caps === b.caps && a.color === b.color && a.alpha === b.alpha && a.spacing === b.spacing && a.underline === b.underline && a.strike === b.strike && a.href === b.href;
}

/** The paragraph's alignment from CSS `text-align`. */
export function alignOf(a: string): "l" | "ctr" | "r" | "just" {
  if (a === "center" || a === "-webkit-center") return "ctr";
  if (a === "right" || a === "end" || a === "-webkit-right") return "r";
  if (a === "justify") return "just";
  return "l";
}

/** The visible words of runs (for a test and the report). */
export const wordsOf = (runs: readonly WalkRun[]): string => runs.map((r) => r.text).join("");
