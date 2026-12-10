// Which face a run of text names in the file. The browser hands over the whole font stack
// (`ui-monospace, SFMono-Regular, Menlo, "Liberation Mono", monospace`), and its first entry
// is not always a font: CSS generic and system keywords (`ui-monospace`, `system-ui`,
// `sans-serif`) mean "the platform's face of this kind", which no other application knows by
// that word, and a named face the machine lacks (`SFMono-Regular` on Linux) is drawn by the
// next entry instead. So the walk takes the first named entry the page can draw (a loaded web
// font, or a face installed where the slide was drawn; the page tells which, see capture.ts),
// and keeps the stack's kind (mono, serif, sans) beside it. Where no named entry is usable, it
// names a face every Office install has for that kind. The kind is written on the run too
// (`pitchFamily`), so an application that lacks the named face substitutes one of the right
// kind instead of its default.
//
// Pure.

import type { Capture, Generic } from "./types";

export type { Generic };

/** CSS generic and system family keywords, with the kind each stands for (null: a keyword
 *  that names no kind the file can state). */
const KEYWORDS: Record<string, Generic | null> = {
  monospace: "mono",
  "ui-monospace": "mono",
  serif: "serif",
  "ui-serif": "serif",
  "sans-serif": "sans",
  "ui-sans-serif": "sans",
  "ui-rounded": "sans",
  "system-ui": "sans",
  "-apple-system": "sans",
  blinkmacsystemfont: "sans",
  cursive: null,
  fantasy: null,
  math: null,
  emoji: null,
  fangsong: null,
};

/** A face of each kind that every Office install has, for a stack with no usable name. */
export const OFFICE_FACE: Record<Generic, string> = { mono: "Courier New", serif: "Times New Roman", sans: "Arial" };

/** DrawingML's `pitchFamily` for each kind: the pitch (fixed 1, variable 2) in the low bits
 *  and the family (roman 0x10, swiss 0x20, modern 0x30) in the high ones. */
export const PITCH_FAMILY: Record<Generic, number> = { mono: 49, sans: 34, serif: 18 };

/** The CSS generic keyword for a kind, to draw the face in a browser with its fallback. */
export const CSS_GENERIC: Record<Generic, string> = { mono: "monospace", serif: "serif", sans: "sans-serif" };

/** The entries of a computed `font-family`, in order, without their quotes. An unquoted entry
 *  that is a keyword stays one; a quoted keyword (`"serif"`) is a name. */
export function stackEntries(stack: string): Array<{ name: string; keyword: boolean }> {
  const out: Array<{ name: string; keyword: boolean }> = [];
  for (const m of stack.matchAll(/\s*(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|([^,]+))\s*(?:,|$)/g)) {
    const quoted = m[1] ?? m[2];
    const name = (quoted ?? m[3] ?? "").trim();
    if (!name) continue;
    out.push({ name, keyword: quoted === undefined && name.toLowerCase() in KEYWORDS });
  }
  return out;
}

/** The kind of face a stack asks for: its first generic keyword's, if it has one. */
export function genericOf(stack: string): Generic | undefined {
  for (const e of stackEntries(stack)) if (e.keyword && KEYWORDS[e.name.toLowerCase()]) return KEYWORDS[e.name.toLowerCase()]!;
  return undefined;
}

/** The face a stack names for the file: its first named entry the page can draw (`usable`,
 *  every name when not given), else the Office face of its kind (Arial without a kind), and
 *  the kind. */
export function resolveFamily(stack: string, usable?: (name: string) => boolean): { family: string; generic?: Generic } {
  const generic = genericOf(stack);
  const named = stackEntries(stack).filter((e) => !e.keyword);
  const hit = named.find((e) => !usable || usable(e.name));
  return { family: hit?.name ?? OFFICE_FACE[generic ?? "sans"], ...(generic ? { generic } : {}) };
}

/** A capture with each text's family resolved from its stack against the faces the page
 *  could draw. Text read without a stack (an older capture) keeps its family. */
export function resolveFonts(cap: Capture): Capture {
  const faces = cap.faces ? new Set(cap.faces.map((f) => f.toLowerCase())) : null;
  const usable = faces ? (n: string) => faces.has(n.toLowerCase()) : undefined;
  const memo = new Map<string, { family: string; generic?: Generic }>();
  return {
    ...cap,
    inline: cap.inline.map((p) => {
      if (p.kind !== "text" || p.style.stack === undefined) return p;
      let r = memo.get(p.style.stack);
      if (!r) memo.set(p.style.stack, (r = resolveFamily(p.style.stack, usable)));
      return { ...p, style: { ...p.style, family: r.family, ...(r.generic ? { generic: r.generic } : {}) } };
    }),
  };
}

/** A family for CSS: the name quoted, then the kind's generic keyword when known. */
export function cssFamily(family: string, generic?: Generic): string {
  const q = `"${family.replace(/["\\]/g, "")}"`;
  return generic ? `${q}, ${CSS_GENERIC[generic]}` : q;
}
