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
const frameWindow = { postMessage: (m: Record<string, unknown>) => posted.push(m) };
const saved = { window: (globalThis as { window?: unknown }).window, location: (globalThis as { location?: unknown }).location };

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
  const transport = {
    handEdit: async (body: Record<string, unknown>) => {
      if (body.action === "part-options") asked++;
      return answer;
    },
  } as unknown as DevTransport;
  host = createEditHost({ contentWindow: frameWindow } as unknown as HTMLIFrameElement, transport, () => 0);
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
