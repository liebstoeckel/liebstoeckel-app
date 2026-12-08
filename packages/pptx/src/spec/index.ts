// The deck source writers, pure and browser-safe: structured slides to TSX, and a slide's
// free layer to its literal list.
export { CHART_KINDS, type BigStatSlideSpec, type BulletSpec, type BulletsSlideSpec, type ChartKind, type ChartSlideSpec, type ClosingSlideSpec, type ColumnSpec, type DeckShape, type QuoteSlideSpec, type SectionSlideSpec, type SlideLayout, type SlideSpec, type StatSpec, type TitleSlideSpec, type TwoColumnSlideSpec } from "./types";
export { CHART_BINDINGS, SPARKLINE_BINDING, type ChartBinding } from "./charts";
export { renderDeck, renderSlide, type RenderDeckOptions, type RenderedDeck, type RenderedSlide } from "./render";
export { LayerWriteError, layerItemLine, layerLiteral, type LayerItemSpec } from "./layer";
