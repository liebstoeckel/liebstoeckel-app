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
  /** A slide drawn by its own code that could not leave as what the browser draws: it is
   *  one picture of the whole slide, as before. */
  "walk-floor",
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
 *  a slide drawn only from its free layer, a slide drawn by its own code that left as what
 *  the browser draws (`drawn`: text boxes, shapes and pictures of single elements, its
 *  source carried), or a picture of it (carried). */
export type Became = `layout:${string}` | "section" | "free" | "drawn" | "picture";

/** Why an element of a drawn slide is a picture: a closed set. `chart` (every chart is one
 *  picture), `rule:<kind>` (a kind of element the file cannot hold, or a kind known to draw
 *  differently there), `self-check` (it drew differently in the export's own check). */
export const PICTURE_REASONS = ["chart", "rule", "self-check"] as const;
export type PictureReason = "chart" | "self-check" | `rule:${string}`;

/** Whether a string is a picture reason of the closed set. */
export function isPictureReason(v: unknown): v is PictureReason {
  if (typeof v !== "string") return false;
  if (v.startsWith("rule:")) return /^rule:[a-z0-9-]{1,40}$/.test(v);
  return v === "chart" || v === "self-check";
}

/** How a slide drawn by its own code gives the file its title, a closed set:
 *  - `placeholder`: the title's text box is the slide's title placeholder (`item` names it);
 *  - `no-title`: no heading of the slide is its title by the rule (the first `h1`, a heading
 *    of level 1 or an element marked `data-lst-part="title"`, else the first `h2` or heading of
 *    level 2, in the upper half of the slide), or its title sits under something it cannot
 *    be lifted above: the slide has no title placeholder;
 *  - `title-pictured`: the title is drawn inside a picture (a rule, the self-check, or the
 *    whole slide as one picture): no placeholder, and the picture's alternative text holds
 *    the title's words. */
export const TITLE_CODES = ["placeholder", "no-title", "title-pictured"] as const;
export type TitleCode = (typeof TITLE_CODES)[number];

/** What a drawn slide came out as: the share of it that is native, and each picture in it. */
export interface WalkReport {
  /** Fractions from 0 to 1, two places: words in native text boxes over the slide's words
   *  (words inside charts not counted); native shapes over the slide's shapes; and the
   *  share of the slide no picture covers (on a 16 px grid). */
  share: { words: number; shapes: number; area: number };
  /** Each picture: its item id on the slide, why, and in words what it shows. */
  pictures: Array<{ item: string; reason: PictureReason; detail: string }>;
  /** Its colours (each run's, fill's, stroke's, gradient stop's and bullet's): how many are
   *  written as the brand's tones (a theme colour where the tone has a slot in the theme,
   *  else the tone's own colour, which an import reads back as the tone), and the colours
   *  that stay literal because no brand tone is within a small distance of them (`#RRGGBB`,
   *  each once). A literal colour is the slide's own choice, kept on purpose, not a fault. */
  colors: { theme: number; literal: string[] };
}

export interface ReportSlide {
  /** 1-based, in the deck's order. */
  n: number;
  id: string;
  /** The slide's title as plain text, or "" when it has none. */
  title: string;
  became: Became;
  hidden: boolean;
  carried: CarriedEntry[];
  /** A drawn slide: what came out native and what as pictures. */
  walk?: WalkReport;
  /** A slide drawn by its own code (drawn, or one picture as the walk's floor): whether its
   *  title is the file's title placeholder, and which item it is. */
  outline?: { title: TitleCode; item?: string };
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

/** What an import made of a change the file holds on a slide drawn by its own code: a
 *  closed set, like the reasons.
 *  - `text-patched`: words changed within one literal of the slide's code: that literal
 *    took the new words, in its own form, and the deck builds and shows them;
 *  - `text-reverted`: such a change, not taken; `check` says which check it failed;
 *  - `text-computed`: changed words the code computes (a prop passed on, data, an expression);
 *  - `text-across-literals`: a change that spans words from more than one place in the code;
 *  - `moved`, `recolored`, `added`, `removed`: an item moved or resized, restyled, new in
 *    the file, or deleted there.
 *  Every kind but `text-patched` leaves the slide's source as it was. */
export const FINDING_KINDS = ["text-patched", "text-reverted", "text-computed", "text-across-literals", "moved", "recolored", "added", "removed"] as const;
export type FindingKind = (typeof FINDING_KINDS)[number];

/** Why a change of words within one literal was not taken, a closed set:
 *  - `patch_unverified`: no Chromium to build the deck and look at the slide, and a patch
 *    is never taken unseen;
 *  - `build`: the deck did not build with the new words;
 *  - `show`: the slide did not show the new words;
 *  - `read-back`: the patched code did not read back as the same literals with the new words
 *    (for MDX: the same text nodes, marks and structure, only that span's words new);
 *  - `characters`: the new words hold what a literal cannot take by hand (a line break, a
 *    backslash, an entity), or are too long;
 *  - `same-literal`: two items changed the words of one literal;
 *  - `empty`: every word of the literal was deleted;
 *  - `source-changed`: the deck's file changed since the export;
 *  - `structure`: on an MDX slide, the edit adds or removes a line (a new list item or
 *    paragraph), which would change the Markdown's structure. */
export const PATCH_CHECKS = ["patch_unverified", "build", "show", "read-back", "characters", "same-literal", "empty", "source-changed", "structure"] as const;
export type PatchCheck = (typeof PATCH_CHECKS)[number];

/** One change of the file on a slide drawn by its own code, and what the import made of it. */
export interface ImportFinding {
  /** 1-based slide, in the file's order. */
  slide: number;
  /** The item's id (`walk.t3`), or its name in the file when it has none of ours. */
  item: string;
  kind: FindingKind;
  /** For `text-reverted`: the check it failed. */
  check?: PatchCheck;
  /** Where the words are in the deck (deck-relative file, 1-based line), when traced. */
  source?: { file: string; line: number };
  /** In one line, what to do next. */
  next: string;
}

/** Whether a string is a finding kind of the closed set. */
export const isFindingKind = (v: unknown): v is FindingKind => typeof v === "string" && (FINDING_KINDS as readonly string[]).includes(v);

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
  counts: { native: number; free: number; drawn: number; carried: number };
  warnings: ReportWarning[];
  /** An import into the deck a file came from: each change the file holds on a slide drawn
   *  by its own code, and what became of it. */
  findings?: ImportFinding[];
}

/** The counts of a report's slides: native (a layout or a section slide), free (only the
 *  free layer), drawn (as the browser draws it) and carried (a picture). */
export function countSlides(slides: readonly ReportSlide[]): PptxReport["counts"] {
  const counts = { native: 0, free: 0, drawn: 0, carried: 0 };
  for (const s of slides) {
    if (s.became === "picture") counts.carried++;
    else if (s.became === "free") counts.free++;
    else if (s.became === "drawn") counts.drawn++;
    else counts.native++;
  }
  return counts;
}

/** The report for a person: one summary line, a line per carried slide or part with its
 *  reason, the fonts the other machine needs, and the warnings. Not a per-slide dump. */
export function reportLines(r: PptxReport): string[] {
  const n = r.slides.length;
  const what = r.action === "export" ? `exported ${n} slide${n === 1 ? "" : "s"} to ${r.file}` : `imported ${n} slide${n === 1 ? "" : "s"} into ${r.deck}`;
  const parts = [`${r.counts.native} native`, `${r.counts.free} free layer`, ...(r.counts.drawn ? [`${r.counts.drawn} drawn`] : []), `${r.counts.carried} as pictures`];
  const charts = r.slides.reduce((n, s) => n + (s.walk?.pictures.filter((p) => p.reason === "chart").length ?? 0), 0);
  const lines = [`✓ ${what} (${parts.join(", ")})${charts ? `; ${charts} chart${charts === 1 ? "" : "s"} as pictures` : ""}`];
  for (const s of r.slides) {
    // A drawn slide gets a line only for pictures other than charts.
    const other = s.walk?.pictures.filter((p) => p.reason !== "chart") ?? [];
    if (other.length) lines.push(`   slide ${s.n}: drawn, ${other.length} picture${other.length === 1 ? "" : "s"} (${[...new Set(other.map((p) => p.reason))].join(", ")}), ${Math.round(s.walk!.share.words * 100)}% of words native`);
    for (const c of s.carried) {
      if (c.reason === "walk-floor") lines.push(`   slide ${s.n}: one picture (${c.reason}) ${c.detail}; try --slide-pictures, or see --json`);
      else lines.push(`   slide ${s.n}${c.part === "slide" ? "" : ` ${c.part}`}: carried (${c.reason}) ${c.detail}`);
    }
  }
  // Colours the walk kept as they are: one line for the deck, never a warning.
  const literal = new Set(r.slides.flatMap((s) => s.walk?.colors.literal ?? []));
  if (literal.size) lines.push(`   ${literal.size} color${literal.size === 1 ? "" : "s"} kept literal, not brand tones`);
  if (r.fonts.length && r.action === "import") lines.push(`   fonts: ${r.fonts.map((f) => `${f.family}${f.available ? "" : f.fallback ? ` (where it is missing: ${f.fallback.family}, ${f.fallback.metric ? "same widths" : "other widths"})` : " (where it is missing: the system font)"}`).join(", ")}`);
  else if (r.fonts.length) lines.push(`   fonts it needs: ${r.fonts.map((f) => `${f.family}${f.available ? "" : " (install it where the file is opened)"}`).join(", ")}`);
  for (const f of r.findings ?? []) lines.push(`   slide ${f.slide} ${f.item}: ${f.kind}${f.check ? ` (${f.check})` : ""}${f.source ? ` at ${f.source.file}:${f.source.line}` : ""}; ${f.next}`);
  // The fonts line already says which fonts to install.
  for (const w of r.warnings.filter((x) => x.code !== "font-missing")) lines.push(`   warning${w.slide ? ` (slide ${w.slide})` : ""}: ${w.message}`);
  return lines;
}
