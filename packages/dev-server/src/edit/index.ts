// Hand edits on a deck's source: the pure planning and splice logic every editor
// shares (the dev server, the dashboard), the messages between a deck's page and
// its editor, and the edit code that runs in the page.
export * from "./splice";
export * from "./plan";
export * from "./messages";
export * from "./literals";
export * from "./slides";
export { editFrame, editFrameSource, type EditFrameNames } from "./frame";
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
