// The dev shell's edit host follows the selected layout part's file: a change on
// disk shows in the bar, a part the file now builds in code is let go with the
// reason, and a slide half rewritten keeps the selection. No DOM: the window, the
// frame and the dev server are stand-ins.
import { afterEach, beforeEach, expect, test } from "bun:test";
import type { DevTransport } from "../drawer/bridge";
import { createEditHost, DEV_EDIT_FRAME, type EditHost } from "./edit-host";

const ORIGIN = "http://dev.local";
let listeners: Array<(e: MessageEvent) => void> = [];
let posted: Array<Record<string, unknown>> = [];
let answer: Record<string, unknown> = {};
let asked = 0;
let host: EditHost;
let changes = 0;
let went: number[] = [];
const frameWindow = { postMessage: (m: Record<string, unknown>) => posted.push(m) };
const iframe = { contentWindow: frameWindow } as unknown as HTMLIFrameElement;
const saved = { window: (globalThis as { window?: unknown }).window, location: (globalThis as { location?: unknown }).location, document: (globalThis as { document?: unknown }).document };

const fromFrame = (data: Record<string, unknown>) => {
  for (const l of listeners) l({ source: frameWindow, origin: ORIGIN, data: { source: DEV_EDIT_FRAME, ...data } } as unknown as MessageEvent);
};
const settle = () => Bun.sleep(10);
const ok = (tone: string) => ({ ok: true, noun: "the heading", text: true, figure: null, current: { tone, bold: false, italic: false, hidden: false, moved: false } });

beforeEach(async () => {
  listeners = [];
  posted = [];
  asked = 0;
  answer = ok("accent");
  const g = globalThis as unknown as { window: unknown; location: unknown };
  g.window = {
    addEventListener: (_t: string, l: (e: MessageEvent) => void) => listeners.push(l),
    removeEventListener: (_t: string, l: (e: MessageEvent) => void) => (listeners = listeners.filter((x) => x !== l)),
  };
  g.location = { origin: ORIGIN };
  // The deck's frame has the focus, as it does when a key is pressed in it.
  (globalThis as unknown as { document: unknown }).document = { activeElement: iframe };
  changes = 0;
  went = [];
  const transport = {
    handEdit: async (body: Record<string, unknown>) => {
      if (body.action === "part-options") asked++;
      if (body.action === "part-change") changes++;
      return answer;
    },
  } as unknown as DevTransport;
  host = createEditHost(iframe, transport, () => 0, { goto: (i) => went.push(i) });
  fromFrame({ type: "edit-ready" });
  host.setOn(true);
  fromFrame({ type: "edit-part", seq: 1, slide: 0, part: "title", rect: { x: 10, y: 10, w: 100, h: 20 }, vw: 1000, vh: 500 });
  await settle();
  expect(host.view().layoutPart?.current.tone).toBe("accent");
  posted = [];
});

afterEach(() => {
  host.destroy();
  const g = globalThis as unknown as { window: unknown; location: unknown };
  g.window = saved.window;
  g.location = saved.location;
  (globalThis as unknown as { document: unknown }).document = saved.document;
});

test("a change on disk shows in the bar, once for a burst of writes", async () => {
  answer = ok("muted");
  const before = asked;
  host.filesChanged();
  host.filesChanged();
  await Bun.sleep(200);
  expect(asked).toBe(before + 1);
  expect(host.view().layoutPart?.current.tone).toBe("muted");
});

test("a part the file now builds in code is let go, with the reason", async () => {
  answer = { ok: false, code: "from-code", words: "This part comes from the slide's code." };
  host.filesChanged();
  await Bun.sleep(200);
  expect(host.view().layoutPart).toBeNull();
  expect(host.view().notice?.text).toBe("This part comes from the slide's code.");
  expect(posted.some((m) => m.type === "edit-unselect-block")).toBe(true);
  // Let go: a later change asks nothing.
  const before = asked;
  host.filesChanged();
  await Bun.sleep(200);
  expect(asked).toBe(before);
});

test("a slide half rewritten keeps the selection as it was", async () => {
  answer = { ok: false, code: "stale", words: "The part is not on the slide." };
  host.filesChanged();
  await Bun.sleep(200);
  expect(host.view().layoutPart?.current.tone).toBe("accent");
  expect(host.view().notice).toBeNull();
  expect(posted).toEqual([]);
  // Once the file is whole again, the bar follows it.
  answer = ok("muted");
  host.filesChanged();
  await Bun.sleep(200);
  expect(host.view().layoutPart?.current.tone).toBe("muted");
});

// Keys: the shell's own and the page's reported ones take the same route.
const pageKey = (key: string, mods: Record<string, unknown> = {}) => fromFrame({ type: "edit-key", key, code: "", ctrl: false, meta: false, alt: false, shift: false, typing: false, unsaved: false, ...mods });
const shellKey = (key: string, mods: Record<string, unknown> = {}) => host.key({ key, ...mods }, "editor");

test("Edit mode names the keys the page holds back", () => {
  const fresh = createEditHost(iframe, { handEdit: async () => ({}) } as unknown as DevTransport, () => 0);
  posted = [];
  fresh.setOn(true);
  const mode = posted.find((m) => m.type === "edit-mode") as { keys?: string[] } | undefined;
  expect(mode?.keys).toContain("Mod+B");
  expect(mode?.keys).toContain("Escape");
  fresh.destroy();
});

for (const [name, press] of [
  ["the page", pageKey],
  ["the shell", shellKey],
] as const) {
  test(`Esc from ${name}: the part goes, then Edit mode`, async () => {
    press("Escape");
    await settle();
    expect(posted).toContainEqual({ source: "liebstoeckel-dev-shell", type: "edit-unselect-block", all: true });
    expect(host.view().layoutPart).toBeNull();
    expect(host.view().on).toBe(true);
    press("Escape");
    await settle();
    expect(host.view().on).toBe(false);
  });

  test(`Ctrl+B from ${name} bolds all of the selected part; arrows nudge it`, async () => {
    press("b", { ctrl: true, ctrlKey: true });
    press("ArrowLeft", { shift: true, shiftKey: true });
    await settle();
    expect(changes).toBe(1);
    expect(posted).toContainEqual({ source: "liebstoeckel-dev-shell", type: "edit-nudge", dx: -10, dy: 0 });
  });
}

test("with nothing selected the arrows turn slides, and deck keys do nothing", async () => {
  pageKey("Escape");
  await settle();
  posted = [];
  pageKey("ArrowRight");
  pageKey(" ");
  pageKey("b");
  await settle();
  expect(went).toEqual([1]);
  expect(posted).toEqual([]);
  expect(host.view().on).toBe(true);
});

test("a key the page posts while it does not have the focus is dropped", async () => {
  (globalThis as unknown as { document: unknown }).document = { activeElement: null };
  pageKey("Escape");
  await settle();
  expect(host.view().layoutPart).not.toBeNull();
  expect(posted).toEqual([]);
});

test("keys from the page that change the source are rate limited", async () => {
  for (let i = 0; i < 12; i++) pageKey("b", { ctrl: true });
  await settle();
  expect(changes).toBe(8);
  // The shell's own keys are the person's: not limited.
  for (let i = 0; i < 3; i++) shellKey("b", { ctrlKey: true });
  await settle();
  expect(changes).toBe(11);
});

test("a key that is off says why under the bar", async () => {
  // No text is being edited: Ctrl+B has nothing to do on a part without text.
  answer = { ok: true, noun: "the picture", text: false, figure: null, current: { bold: false, italic: false, hidden: false, moved: false } };
  fromFrame({ type: "edit-part", seq: 2, slide: 0, part: "image", rect: { x: 10, y: 10, w: 100, h: 20 }, vw: 1000, vh: 500 });
  await settle();
  expect(shellKey("b", { ctrlKey: true })).toBe(false);
  answer = { ok: true, marks: true };
  fromFrame({ type: "edit-begin", seq: 3, slide: 0, target: { kind: "literal", original: "Hi", nth: 0, of: 1 }, rect: { x: 0, y: 0, w: 10, h: 10 }, vw: 100, vh: 100 });
  await settle();
  // A caret only, no words selected: bold is off, with the reason.
  expect(shellKey("b", { ctrlKey: true })).toBe(true);
  expect(host.view().notice?.text).toBe("Select some words first.");
});

test("one selection value: the part, then the words selected in its text", async () => {
  expect(host.view().selection).toEqual({ slide: 0, items: ["title"] });
  answer = { ok: true, marks: true };
  fromFrame({ type: "edit-begin", seq: 4, slide: 0, target: { kind: "rich", original: "Revenue grew", nth: 0, of: 1 }, rect: { x: 0, y: 0, w: 10, h: 10 }, vw: 100, vh: 100 });
  await settle();
  fromFrame({ type: "edit-select", session: 4, rect: { x: 0, y: 0, w: 10, h: 10 }, vw: 100, vh: 100, marks: {}, range: true, whole: false, from: 8, to: 12 });
  expect(host.view().selection).toEqual({ slide: 0, items: ["title"], text: { path: "title", from: 8, to: 12 } });
  // A place the page claims outside the text's bounds is not kept.
  fromFrame({ type: "edit-select", session: 4, rect: { x: 0, y: 0, w: 10, h: 10 }, vw: 100, vh: 100, marks: {}, range: true, whole: false, from: 9, to: 3 });
  expect(host.view().session?.range).toEqual({ from: 8, to: 12 });
});

test("Undo goes back to the slide of the change and selects its words again", async () => {
  let slideNow = 2;
  posted = [];
  const going: number[] = [];
  const steps: Array<Record<string, unknown>> = [];
  const transport = {
    handEdit: async (body: Record<string, unknown>) => {
      steps.push(body);
      if (body.action === "check") return { ok: true, marks: true };
      if (body.action === "commit") return { ok: true, file: "slides/03.tsx", inverse: [{ from: 40, to: 52, expect: "**grew**", insert: "grew" }], shifts: [] };
      if (body.action === "splices") return { ok: true, inverse: [{ from: 40, to: 44, expect: "grew", insert: "**grew**" }] };
      return ok("accent");
    },
  } as unknown as DevTransport;
  const h = createEditHost(iframe, transport, () => slideNow, { goto: (i) => going.push(i) });
  fromFrame({ type: "edit-ready" });
  h.setOn(true);
  fromFrame({ type: "edit-part", seq: 1, slide: 2, part: "bullets.1", rect: { x: 10, y: 10, w: 100, h: 20 }, vw: 1000, vh: 500 });
  await settle();
  fromFrame({ type: "edit-begin", seq: 2, slide: 2, target: { kind: "rich", original: "Revenue grew", nth: 0, of: 1 }, rect: { x: 0, y: 0, w: 10, h: 10 }, vw: 100, vh: 100 });
  await settle();
  fromFrame({ type: "edit-select", session: 2, rect: { x: 0, y: 0, w: 10, h: 10 }, vw: 100, vh: 100, marks: {}, range: true, whole: false, from: 8, to: 12 });
  fromFrame({ type: "edit-commit", seq: 3, session: 2, slide: 2, commit: { changes: [{ target: { kind: "rich", original: "Revenue grew", nth: 0, of: 1 }, now: "Revenue grew" }], op: { op: "wrap", a: 8, b: 12, with: { kind: "format", format: "bold" } } } });
  await settle();
  expect(h.view().canUndo).toBe(true);
  // The person went on to another slide.
  slideNow = 5;
  posted = [];
  h.undo();
  // The page saves what is typed and lets the text go first.
  expect(posted).toContainEqual({ source: "liebstoeckel-dev-shell", type: "edit-stop" });
  fromFrame({ type: "edit-end", session: 2 });
  await settle();
  expect(going).toEqual([2]);
  expect(posted).toContainEqual({ source: "liebstoeckel-dev-shell", type: "edit-selection", slide: 2, pick: { kind: "part", part: "bullets.1" }, text: { from: 8, to: 12 } });
  // Redo puts the bold back, on the same slide and words.
  slideNow = 2;
  posted = [];
  h.redo();
  await settle();
  expect(posted).toContainEqual({ source: "liebstoeckel-dev-shell", type: "edit-selection", slide: 2, pick: { kind: "part", part: "bullets.1" }, text: { from: 8, to: 12 } });
  h.destroy();
});

test("typing saved at three pauses is one Undo, and one Redo; a mark is a step of its own", async () => {
  posted = [];
  const asked: Array<Record<string, unknown>> = [];
  let n = 0;
  const transport = {
    handEdit: async (body: Record<string, unknown>) => {
      asked.push(body);
      if (body.action === "check") return { ok: true, marks: true };
      if (body.action === "commit") return { ok: true, file: "slides/03.tsx", inverse: [{ from: 10 + n, to: 11 + n++, expect: "x", insert: "" }], shifts: [] };
      if (body.action === "splices") return { ok: true, inverse: [{ from: 1, to: 1, expect: "", insert: "x" }] };
      return ok("accent");
    },
  } as unknown as DevTransport;
  const h = createEditHost(iframe, transport, () => 0, {});
  fromFrame({ type: "edit-ready" });
  h.setOn(true);
  fromFrame({ type: "edit-part", seq: 1, slide: 0, part: "title", rect: { x: 10, y: 10, w: 100, h: 20 }, vw: 1000, vh: 500 });
  await settle();
  fromFrame({ type: "edit-begin", seq: 2, slide: 0, target: { kind: "rich", original: "Hi", nth: 0, of: 1 }, rect: { x: 0, y: 0, w: 10, h: 10 }, vw: 100, vh: 100 });
  await settle();
  const typed = (seq: number, was: string, now: string, op?: Record<string, unknown>) => fromFrame({ type: "edit-commit", seq, session: 2, slide: 0, commit: { changes: [{ target: { kind: "rich", original: was, nth: 0, of: 1 }, now }], ...(op ? { op } : {}) } });
  typed(3, "Hi", "Hi t");
  await settle();
  typed(4, "Hi t", "Hi th");
  await settle();
  typed(5, "Hi th", "Hi th", { op: "wrap", a: 0, b: 2, with: { kind: "format", format: "bold" } });
  await settle();
  typed(6, "Hi th", "Hi there");
  await settle();
  typed(7, "Hi there", "Hi there!");
  await settle();
  fromFrame({ type: "edit-end", session: 2 });
  await settle();
  const splices = () => asked.filter((b) => b.action === "splices").length;
  h.undo();
  await settle();
  // The two saves after the mark go together; the mark is next; then the two before it.
  expect(splices()).toBe(2);
  h.undo();
  await settle();
  expect(splices()).toBe(3);
  h.undo();
  await settle();
  expect(splices()).toBe(5);
  expect(h.view().canUndo).toBe(false);
  h.redo();
  await settle();
  expect(splices()).toBe(7);
  // Typing taken back or put back selects its part, never a caret in its text.
  const sel = posted.filter((m) => m.type === "edit-selection").at(-1);
  expect(sel).toEqual({ source: "liebstoeckel-dev-shell", type: "edit-selection", slide: 0, pick: { kind: "part", part: "title" } });
  h.destroy();
});
