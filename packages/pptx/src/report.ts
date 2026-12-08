// The report both commands give, export and import alike: per slide what it became and what
// was carried and why, the brand, the fonts the other machine needs, counts and warnings.
// It is what `--json` prints and what the human summary is made from, and it is public API:
// an agent branches on `became` and on the closed set of `reason` codes, so a new code is a
// change of the package's contract.

/** Why a part or a slide was carried instead of converted: a closed set. */
export const CARRIED_REASONS = [
  /** A component of the deck's own (or of a package) that is not one of the layouts. */
  "custom-component",
  /** Motion the other side has no equivalent for (shared-element moves, springs). */
  "motion",
  /** Code that animates between steps. */
  "animated-code",
  /** A live plugin (a poll, questions, reactions): its fallback picture travels. */
  "plugin",
  /** An element outside the core; the code is `unsupported-element:<kind>`. */
  "unsupported-element",
  /** A carried part changed on the other side: it comes back flattened. */
  "edited-carried-flattened",
  /** Nothing could draw the part's picture (no Chromium on export, no renderer on import). */
  "no-renderer",
] as const;

export type CarriedReasonBase = (typeof CARRIED_REASONS)[number];
/** A reason code: one of the closed set, `unsupported-element` with the element's kind. */
export type CarriedReason = Exclude<CarriedReasonBase, "unsupported-element"> | `unsupported-element:${string}`;

/** Whether a string is a reason code of the closed set. */
export function isCarriedReason(v: unknown): v is CarriedReason {
  if (typeof v !== "string") return false;
  if (v.startsWith("unsupported-element:")) return /^unsupported-element:[a-z0-9-]{1,40}$/.test(v);
  return (CARRIED_REASONS as readonly string[]).includes(v) && v !== "unsupported-element";
}

/** One thing carried: the part (`slide` for the whole slide, a part name, `layer.<id>`), why
 *  (a code), and the detail in words. */
export interface CarriedEntry {
  part: string;
  reason: CarriedReason;
  detail: string;
}

/** What a slide became: one of the deck's layouts (`layout:BulletsSlide`), a section slide,
 *  a slide drawn only from its free layer, or a picture of it (carried). */
export type Became = `layout:${string}` | "section" | "free" | "picture";

export interface ReportSlide {
  /** 1-based, in the deck's order. */
  n: number;
  id: string;
  /** The slide's title as plain text, or "" when it has none. */
  title: string;
  became: Became;
  hidden: boolean;
  carried: CarriedEntry[];
}

/** Warning codes, a closed set like the reasons. */
export const WARNING_CODES = [
  /** The backdrop could not be drawn as a picture (no Chromium): the master takes the brand's ground colour. */
  "backdrop-flat",
  /** A font the file names is not one a machine without it has; it will fall back there. */
  "font-missing",
  /** A value the other side cannot hold was left out or simplified (in words). */
  "simplified",
  /** The brand the deck names was not found; the default brand was used. */
  "brand-unknown",
  /** A transition or animations the other side has no equivalent for: on export left out
   *  (the slide cuts in), on import kept for the next export but not shown in the deck. */
  "dropped",
] as const;
export type WarningCode = (typeof WARNING_CODES)[number];

export interface ReportWarning {
  code: WarningCode;
  message: string;
  /** 1-based slide, when it is about one. */
  slide?: number;
}

export interface ReportFont {
  family: string;
  /** Every font the file names must be on the machine that opens it to look as here. */
  needed: true;
  /** Whether it is a font every machine has; null when that cannot be told. */
  available: boolean | null;
  /** An import's open face the deck bundles and draws where this one is missing, and
   *  whether it is drawn to this one's metrics (its text then keeps its widths). */
  fallback?: { family: string; metric: boolean };
}

/** The report of one export or import. Carried parts are not failures: `ok` stays true. */
export interface PptxReport {
  ok: true;
  action: "export" | "import";
  /** The .pptx written or read. */
  file: string;
  /** The deck folder read or written. */
  deck: string;
  slides: ReportSlide[];
  /** The brand: its name, and on import whether it is a proposal (a new brand file). */
  brand: { name: string; proposed: boolean };
  fonts: ReportFont[];
  counts: { native: number; free: number; carried: number };
  warnings: ReportWarning[];
}

/** The counts of a report's slides: native (a layout or a section slide), free (only the
 *  free layer) and carried (a picture). */
export function countSlides(slides: readonly ReportSlide[]): PptxReport["counts"] {
  const counts = { native: 0, free: 0, carried: 0 };
  for (const s of slides) {
    if (s.became === "picture") counts.carried++;
    else if (s.became === "free") counts.free++;
    else counts.native++;
  }
  return counts;
}

/** The report for a person: one summary line, a line per carried slide or part with its
 *  reason, the fonts the other machine needs, and the warnings. Not a per-slide dump. */
export function reportLines(r: PptxReport): string[] {
  const n = r.slides.length;
  const what = r.action === "export" ? `exported ${n} slide${n === 1 ? "" : "s"} to ${r.file}` : `imported ${n} slide${n === 1 ? "" : "s"} into ${r.deck}`;
  const parts = [`${r.counts.native} native`, `${r.counts.free} free layer`, `${r.counts.carried} as pictures`];
  const lines = [`✓ ${what} (${parts.join(", ")})`];
  for (const s of r.slides) {
    for (const c of s.carried) lines.push(`   slide ${s.n}${c.part === "slide" ? "" : ` ${c.part}`}: carried (${c.reason}) ${c.detail}`);
  }
  if (r.fonts.length && r.action === "import") lines.push(`   fonts: ${r.fonts.map((f) => `${f.family}${f.available ? "" : f.fallback ? ` (where it is missing: ${f.fallback.family}, ${f.fallback.metric ? "same widths" : "other widths"})` : " (where it is missing: the system font)"}`).join(", ")}`);
  else if (r.fonts.length) lines.push(`   fonts it needs: ${r.fonts.map((f) => `${f.family}${f.available ? "" : " (install it where the file is opened)"}`).join(", ")}`);
  // The fonts line already says which fonts to install.
  for (const w of r.warnings.filter((x) => x.code !== "font-missing")) lines.push(`   warning${w.slide ? ` (slide ${w.slide})` : ""}: ${w.message}`);
  return lines;
}
