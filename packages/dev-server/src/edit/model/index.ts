// The document model of a slide and the changes planned on it.
export { MODEL_WORDS, nodeAt, readSlide, type DocNode, type NodeKind, type SlideDoc } from "./read";
export { OP_WORDS, fullWords, itemNoun, lastWords, listState, partChangeOps, planOp, planOps, readListOp, type ListOp, type ListState, type Op, type OpOptions, type OpPlanned, type OpRefusal, type OpSelection } from "./ops";
export { TEXT_WORDS, applyRich, joinRich, planTextOp, replacedRange, splitRich, stringAt, stringPath, writeRichString, type MarkOp, type RichChange, type TextMark, type TextOp, type ReplacedRange, type PasteOp } from "./text";
export { ORDER_WORDS, OVERRIDE_WORDS, orderWhy, partsAround, planOverride, writeParts, type OverrideOp, type PartChange, type OverridePatch } from "./override";
export { FIGURE_PATH, planFigureSet } from "./figure";
export { PICTURE_PATH, pictureSetOp, planPictureChange, planPictureSet, type SetOp } from "./picture";
export { KEY_WORDS, LIST_KEYS, MOVE_KEYS, keyFits, listTextAt, planListKey, type KeyPlanned, type ListKey, type ListText } from "./keys";
export { MDX_WORDS, boxIsOurs, componentIsOurs, mdxListItems, mdxTexts, type MdxText, mdxNodeAround, mdxNodeAt, mdxPathAt, readMdx, type BoxNumbers, type MdxDoc, type MdxNode } from "./read-mdx";
export { MDX_KEY_WORDS, inlineCuts, mdxListTextAt, planMdxListKey, planMdxMove, planMdxRemove, type MdxKeyPlanned } from "./mdx-blocks";
export { planAtOps, textOpen, proseOf, lineLead, innerLead, plainProse, renderMap, type TextAt } from "./mdx-text";
export { boxOpen, planBoxOverride, sizedParts, type BoxOptions, type Sized } from "./box";
export { componentEditOp, componentPath, planComponentOp, type ComponentOp } from "./component";
export { canAddFirstSlide, planEntryOp, readEntry, slideActionOp, SLIDE_WORDS, type EntryNode, type EntryOp, type EntryPlanned, type NewSlide } from "./entry";
export { blockPathAt, planInsertOp, type InsertOp, type InsertPlanned, type SlideContext } from "./insert";
export { CLIP_LIMITS, CLIP_MIME, CLIP_WORDS, cleanItem, cleanMarkup, clipCharts, clipFormats, copyClip, copyManyClip, htmlLines, itemText, plainLines, readClip, readClipJson, wordsClip, type Clip, type ClipStrings, type LastCopy } from "./clipboard";
export { PASTE_WORDS, planDuplicate, planPaste, planPasteTyping, type PastePlanned } from "./paste";
export { MANY_WORDS, manyPick, nounList, outermost, planMany, manyListBounds, withoutContainers, type ManyChange, type ManyPlanned } from "./many";
export { CANVAS, KEEP, LAYER_MAX, freeChartOps, freeChartViews, LAYER_NEW_TEXT, LAYER_PATH, LAYER_WORDS, cleanLayerItem, deckPicture, itemValue, keepOnCanvas, layerItem, layerNoun, layerView, ORDER_LAYER_WORDS, planLayerOp, planLayerPaste, readLayer, seenOrder, textBoxLeft, behindWhy, type LayerDoc, type LayerOrder, type LayerEntry, type LayerHandles, type LayerKind, type LayerView, type ShapeKind } from "./layer";
export { FREE_WORDS, freeable, freedOf, freedPart, freeWhy, mirrorPart, type FreeBox, type FreeOp, type UnfreeOp } from "./free";
export { galleryLayouts, layoutHint, layoutSlideText, layoutSuffix, newSlideTitle, type GalleryLayout } from "./new-slide";
export { LAYOUT_PATH, MAP_WORDS, changeLayoutWhy, planLayoutChange, slideLayout, type LayoutChangePlanned } from "./map-layout";
// The words of a layout text as the slide shows them (its marks left out), for editors
// that show a text in a field of their own.
export { plainText } from "@liebstoeckel/components/markup";
export { ADD_TEXT_WORDS, emptyTextOps, isOptionalText, missingTexts, startWords, type AttrInsertOp, type MissingText } from "./add-text";
export { NOTES_MAX, NOTES_PATH, NOTES_WORDS, notesLiteral, readNotes, type NotesNode } from "./notes";
export { deckPlaceholders, placeholderLine, placeholdersOf, placeholderWords, slidePlaceholders, type Placeholder } from "./placeholder";
export { CHART_SIZE, CHART_WORDS, FREE_CHARTS, chartDefaults, freeChart } from "./layer-chart";
