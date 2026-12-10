// @liebstoeckel/pptx/walk: a slide drawn by its own code, read from the browser and written
// as what the browser draws. The export uses it through `deckModel`; the entry is for tools
// that measure or check the walk (a capture's plan, its DrawingML, the in-page readers).
export * from "./types";
export { bleedOf, borderOf, parseColor, parseGradient, radiusPx, splitTop, translatesOnly, type Rgba } from "./css";
export { bounds, parsePath, primitive, scaleOf, transform, type Cmd } from "./svg";
export { alignOf, runStyle, runsOf, sameLine, sameStyle, wordsOf, type InlinePiece } from "./text";
export { chartReason, flatten, flowElements, lineBoxes, onSlide, picturesOf, planSlide, SLIDE, wordsFrame } from "./plan";
export { textFrame, textSlack, typeface, walkItems, type WalkItem } from "./drawingml";
export { capturePage, clipOf, finalState, finishAnimations, IN_PAGE, isolate, layoutSignature, relayoutSvg, settled, unisolate, walkSlides, WalkUnavailable, type WalkedSlide, type WalkOptions } from "./capture";
export { drawnSlide, nodeIds, pictureReason, walkable, walkReport, WALKED_REASONS } from "./export";
export type { SlidePage, SlideRenderer } from "../source/model";
