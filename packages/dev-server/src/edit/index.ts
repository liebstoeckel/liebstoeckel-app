// Hand edits on a deck's source: the pure planning and splice logic every editor
// shares (the dev server, the dashboard), the messages between a deck's page and
// its editor, and the edit code that runs in the page.
export * from "./splice";
export * from "./plan";
export * from "./messages";
export * from "./literals";
export * from "./slides";
export * from "./arrange";
export { editFrame, editFrameSource, EDIT_FRAME_KEYS, type EditFrameNames, type EditFrameKeys } from "./frame";
export { COMMANDS, GROUPS, LINK_WORDS, linkHref, ALIGNS, STAYS_ON, ORDER_COMMANDS, PRIMARY, TEXT_COMMANDS, blockNoun, command, commandView, newItem, newItemSize, placeWords, runCommand, selectionKind, selectionLevel, shortcutSheet, whyNot, TYPING_KEYS, type SelectionKind, type Command, type CommandId, type CommandGroup, type CommandOption, type EditActions, type EditAsk, type EditState, type LayerHost, type PartCurrent, type RunArg, type RunOut, type RunResult, type When } from "./commands";
export { barLayout, barMenu, menuHeading, menuIds, menuRows, railMenu, slideMenu, type BarGroupId, type MenuItem, type MenuSection, type MenuSubId } from "./menu";
export { LOOSE_TEXT, SELECT_LAYER, SELECT_MAX, SELECT_PART, selectable, marqueeItems, pickPath, pressIntent, reduceSelection, sameSelection, wordAt, type Path, type Pick, type RailSelection, type Selection, type SelectionEvent, type TextRange } from "./selection";
export { PAGE_BURST, PAGE_WINDOW_MS, boundKeys, isMac, keyLabel, keyName, routeKey, shownKeys, type KeyContext, type KeyFrom, type KeyLike, type KeyRoute } from "./keys";
export * from "./blocks";
export { canAddSlideAfter, newSlideFile, skippedInEntry, slideActionable, type EntryContext, type FileChange, type SlideAction } from "./entry";
export { COMPONENT_WORDS, MAX_FIELD, MAX_ROWS, checkValue, elementsOf, findComponents, inspectComponent, missingTargets, namedImports, parseNumber, resolveSpec, sameShape, specFor, type CatalogEntry, type ComponentEdit, type ComponentRef, type FieldKind, type FoundComponent, type ImportBinding, type Inspected, type PropSchema, type PropState, type PropView, type PropsSchema } from "./components";
export * from "./literal-value";
export { scanCode, scanElementAt, flatten, type JsxElement, type JsxAttr } from "./jsx-scan";
export { INSERT_WORDS, MAX_POLL_OPTIONS, insertWhere, type InsertContext, type InsertPart, type InsertWhere } from "./insert";
export * from "./layout";
export * from "./rich";
export * from "./parts";
export * from "./place";
export * from "./figure";
export * from "./image";
export * from "./model";
export * from "./page-ops";
export { LOCK_KEYS, LOCK_WORDS, SURVEY_MAX, isLockKey, lockOf, locksMessage, slideLocks, type LockKey, type SlideLock, type Survey } from "./locks";
export { clickLock, invitesAssistant, isRefusalCode, lockForRefusal, lockNote, lockReason, lockedPointKind, lockedStep, stageBoxOf, withoutAsk, type LastLocks, type LockedHost, type LockedStep } from "./locked";
export { answerHit, clipLines, markCommit, partView, pasteCommit, planRequest, readManyChange, readRequest, selectAnswer, wordsOf, type EditRequest, type HitAnswer, type MarkPlan, type PartView, type RequestPlanned } from "./editor";
export { catchPaste, clipTarget, pasteStrings, writeClip } from "./clip-write";
export { SAVE_WORDS, SKIP_WORDS, conflictOf, decideTextSave, skipText, staleText, type PendingText, type SaveDecision, type TextConflict, type TextSaveInput, type TextSaveOutput } from "./text-save";
