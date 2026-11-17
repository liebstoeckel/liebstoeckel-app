// The document model of a slide and the changes planned on it.
export { MODEL_WORDS, nodeAt, readSlide, type DocNode, type NodeKind, type SlideDoc } from "./read";
export { OP_WORDS, fullWords, itemNoun, lastWords, listState, planOp, planOps, readListOp, type ListOp, type ListState, type Op, type OpPlanned, type OpRefusal, type OpSelection } from "./ops";
export { TEXT_WORDS, planTextOp, stringAt, stringPath, type MarkOp, type TextMark, type TextOp } from "./text";
export { OVERRIDE_WORDS, planOverride, type OverrideOp, type OverridePatch } from "./override";
export { FIGURE_PATH, planFigureSet } from "./figure";
export { PICTURE_PATH, planPictureChange, planPictureSet, type SetOp } from "./picture";
export { KEY_WORDS, LIST_KEYS, keyFits, listTextAt, planListKey, type KeyPlanned, type ListKey, type ListText } from "./keys";
