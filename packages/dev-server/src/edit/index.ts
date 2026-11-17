// Hand edits on a deck's source: the pure planning and splice logic every editor
// shares (the dev server, the dashboard), the messages between a deck's page and
// its editor, and the edit code that runs in the page.
export * from "./splice";
export * from "./plan";
export * from "./messages";
export * from "./literals";
export * from "./slides";
export { editFrame, editFrameSource, EDIT_FRAME_KEYS, type EditFrameNames, type EditFrameKeys } from "./frame";
export { COMMANDS, GROUPS, ALIGNS, blockNoun, command, commandView, runCommand, selectionLevel, shortcutSheet, TYPING_KEYS, type Command, type CommandId, type CommandGroup, type CommandOption, type EditActions, type EditState, type PartCurrent, type RunArg, type RunResult, type When } from "./commands";
export { menuIds, railMenu, slideMenu, type MenuItem, type MenuSection } from "./menu";
export { LOOSE_TEXT, pickPath, pressIntent, reduceSelection, sameSelection, wordAt, type Path, type Pick, type Selection, type SelectionEvent, type TextRange } from "./selection";
export { PAGE_BURST, PAGE_WINDOW_MS, boundKeys, isMac, keyLabel, keyName, routeKey, type KeyContext, type KeyFrom, type KeyLike, type KeyRoute } from "./keys";
export * from "./blocks";
export * from "./entry";
export * from "./components";
export * from "./literal-value";
export { scanCode, scanElementAt, flatten, type JsxElement, type JsxAttr } from "./jsx-scan";
export * from "./insert";
export * from "./layout";
export * from "./rich";
export * from "./parts";
export * from "./place";
export * from "./figure";
export * from "./image";
export * from "./model";
export * from "./page-ops";
