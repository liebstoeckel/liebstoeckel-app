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
// Where a walked slide's words come from in its code, kept in the file as its trace, and how
// an edit of them goes back (the import uses these through `planImport`).
export { cookJsxText, decodeEntities, findLiterals, literalSource, markOf, marksIn, markSource, patchLiteral, stripMarks, traceable, type Literal, type LiteralKind } from "../trace/tsx";
export { boxText, lcsPairs, literalOfNodes, nodesOfBoxes, normalize, planPatch, segmentsOf, textNodes, traceBoxes, tracedNodes, traceStats, type BoxTrace, type NodeStat, type NodeWhy, type PatchPlan, type Seg, type SlideWhy } from "../trace/boxes";
export { printOf, printsOf, readTrace, traceXml, TRACE_VERSION, type Print, type SlideTrace, type TraceItem, type Tracer } from "../trace/format";
export { finishTrace, traceWalked, type MarkedBuild, type TraceTarget, type Traced } from "../trace/export";
export { walkedChanges, type WalkedChange } from "../trace/import";
