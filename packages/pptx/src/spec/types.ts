// The slide-level spec as plain types: the layouts and chart kinds a generated or an
// imported deck is built from. The schemas that check a spec from outside (bounds, the
// layout-safety contract) live with the authoring tools; these types are what the
// renderer below takes, so it stays free of any validation library.

/** The curated chart set. Every kind maps to a registry item that is vendored into the
 *  generated deck as owned source, exactly like `liebstoeckel add`. */
export const CHART_KINDS = ["bar", "horizontal-bar", "line", "area", "donut"] as const;
export type ChartKind = (typeof CHART_KINDS)[number];

/** A point of a list: its words, or its words with a supporting line under them. */
export type BulletSpec = string | { text: string; detail?: string };

/** One side of a two-column slide. */
export interface ColumnSpec {
  heading?: string;
  text?: string;
  bullets?: BulletSpec[];
}

/** One figure of a big-stat slide. Numbers count up on entry; strings show as they are. */
export interface StatSpec {
  value: number | string;
  label: string;
  prefix?: string;
  suffix?: string;
  decimals?: number;
  note?: string;
}

interface SlideCommon {
  /** Speaker notes for the presenter view. */
  notes?: string;
}

export interface TitleSlideSpec extends SlideCommon {
  layout: "title";
  title: string;
  subtitle?: string;
  kicker?: string;
}

export interface SectionSlideSpec extends SlideCommon {
  layout: "section";
  title: string;
  subtitle?: string;
}

export interface BulletsSlideSpec extends SlideCommon {
  layout: "bullets";
  title: string;
  kicker?: string;
  bullets: BulletSpec[];
}

export interface TwoColumnSlideSpec extends SlideCommon {
  layout: "two-column";
  title: string;
  kicker?: string;
  left: ColumnSpec;
  right: ColumnSpec;
}

export interface QuoteSlideSpec extends SlideCommon {
  layout: "quote";
  quote: string;
  attribution?: string;
  role?: string;
}

export interface BigStatSlideSpec extends SlideCommon {
  layout: "big-stat";
  title?: string;
  kicker?: string;
  stats: StatSpec[];
  /** A series drawn as a sparkline beside a single figure. */
  trend?: number[];
}

interface ChartCommon extends SlideCommon {
  layout: "chart";
  title: string;
  kicker?: string;
  /** The one-sentence takeaway shown next to the chart. */
  insight?: string;
}

/** A chart slide carries exactly the rows its vendored chart component expects. */
export type ChartSlideSpec =
  | (ChartCommon & { chart: "bar"; data: Array<{ label: string; value: number }> })
  | (ChartCommon & { chart: "horizontal-bar"; data: Array<{ label: string; value: number }> })
  | (ChartCommon & { chart: "line"; data: Array<{ label: string; points: Array<{ x: number; y: number }> }> })
  | (ChartCommon & { chart: "area"; data: Array<{ x: number; y: number }> })
  | (ChartCommon & { chart: "donut"; data: Array<{ label: string; value: number }> });

export interface ClosingSlideSpec extends SlideCommon {
  layout: "closing";
  title: string;
  subtitle?: string;
  contact?: string;
  url?: string;
}

export type SlideSpec =
  | TitleSlideSpec
  | SectionSlideSpec
  | BulletsSlideSpec
  | TwoColumnSlideSpec
  | QuoteSlideSpec
  | BigStatSlideSpec
  | ChartSlideSpec
  | ClosingSlideSpec;

export type SlideLayout = SlideSpec["layout"];

/** The deck-level fields the renderer reads; a full deck spec may hold more. */
export interface DeckShape {
  title: string;
  subtitle?: string;
  author?: string;
  date?: string;
  brand?: string;
  slides: SlideSpec[];
}
