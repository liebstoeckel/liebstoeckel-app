// @liebstoeckel/pptx: PowerPoint files in and out for liebstoeckel decks. The deck model
// both directions share, its ids, and the writer. The reader is `@liebstoeckel/pptx/read`;
// the deck source writers are `@liebstoeckel/pptx/spec`; the export of a deck folder, as the
// CLI runs it, is `@liebstoeckel/pptx/cli`.
export * from "./model";
export { CANVAS_EMU, CANVAS_PX, EMU_PER_PX, EMU_PER_PT, emuToPx, pxToEmu, pxToSz, szToPx } from "./emu";
export { DECK_TAG, MANIFEST_NS, SLIDE_TAG, carriedXmlPath, itemId, matchItems, matchSlides, parseShapeName, parseSlideName, restoreCarried, sha256, shapeName, slideId, slideIdOfFile, slideName, under, type IdMatch, type ItemCarrier, type ItemClaims, type SlideCarrier, type SlideClaims } from "./ids";
export { TONE_SLOT, alphaOf, colorXml, hex6, schemeOf, toneOfHex, toneOfSlot } from "./colors";
export { writePptx, xfrmXml, type WriteReport, type Written } from "./write/deck";
export { CARRIED_REASONS, PICTURE_REASONS, WARNING_CODES, countSlides, isCarriedReason, isPictureReason, reportLines, type Became, type CarriedEntry, type CarriedReason, type PictureReason, TITLE_CODES, type TitleCode, type PptxReport, type ReportFont, type ReportSlide, type ReportWarning, type WalkReport } from "./report";
export { KEPT_DIR, keptFiles, readKept, type Kept, type KeptMeta, type StandIn } from "./carried";
export { slidePieces, slideState, stateHash } from "./state";
