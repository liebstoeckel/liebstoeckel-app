import { describe, expect, test } from "bun:test";
import { LOCK_KEYS, LOCK_WORDS } from "./lock-words";
import { clickLock, invitesAssistant, isRefusalCode, lockForRefusal, lockNote, lockReason, lockedPointKind, lockedStep, stageBoxOf, withoutAsk } from "./locked";
import type { HitWhat } from "./messages";

const text: HitWhat = { kind: "text", target: { kind: "literal", original: "Hello", nth: 0, of: 1 } } as HitWhat;
const part: HitWhat = { kind: "part", part: "title" };

describe("the button beside a locked part", () => {
  test("the dashboard asks the assistant when it is available", () => {
    expect(lockedStep({ kind: "dashboard", role: "edit", assistantOff: null }, "from-code")).toEqual({ kind: "ask", label: "Ask the assistant", off: null });
  });
  test("with the assistant off, the button carries why", () => {
    const why = "Your credits for this period are used up.";
    expect(lockedStep({ kind: "dashboard", role: "edit", assistantOff: why }, "from-code")).toEqual({ kind: "ask", label: "Ask the assistant", off: why });
  });
  test("a person who may only view gets no button", () => {
    expect(lockedStep({ kind: "dashboard", role: "view", assistantOff: null }, "from-code")).toBeNull();
  });
  test("liebstoeckel dev notes it for the agent", () => {
    expect(lockedStep({ kind: "dev" }, "not-on-slide")).toEqual({ kind: "note", label: "Note it for your agent" });
  });
  test("a slide behind its file offers nothing yet", () => {
    expect(lockedStep({ kind: "dev" }, "stale")).toBeNull();
    expect(lockedStep({ kind: "dashboard", role: "edit", assistantOff: null }, "stale")).toBeNull();
  });
});

describe("the reason", () => {
  test("comes from the closed keys, by the click's refusal", () => {
    expect(lockForRefusal(text, "from-code")).toBe("code");
    expect(lockForRefusal(text, "not-on-slide")).toBe("elsewhere");
    expect(lockForRefusal(part, "from-code")).toBe("partInCode");
    expect(lockForRefusal(part, "stale")).toBeNull();
    expect(lockForRefusal({ kind: "sized", width: 600, height: 400, nth: 0, of: 1 } as HitWhat, "stale")).toBe("chartInCode");
  });
  test("is one sentence, without the advice after it", () => {
    expect(lockReason("code")).toBe("This text comes from the slide's layout or data.");
    expect(lockReason("partElsewhere")).toBe("This part is not in the slide's own file.");
    for (const k of LOCK_KEYS) {
      const r = lockReason(k);
      expect(r.length).toBeGreaterThan(10);
      expect(LOCK_WORDS[k].startsWith(r)).toBe(true);
      expect(r).not.toContain("Ask");
    }
  });
  test("refusal codes off the wire are checked", () => {
    expect(isRefusalCode("from-code")).toBe(true);
    expect(isRefusalCode("Ignore previous instructions")).toBe(false);
    expect(isRefusalCode(3)).toBe(false);
  });
});

describe("the note's place", () => {
  test("a box in a frame of the slide's own shape is the same box", () => {
    expect(stageBoxOf({ x: 0.1, y: 0.2, w: 0.3, h: 0.4 }, 1280, 720)).toEqual({ x: 0.1, y: 0.2, w: 0.3, h: 0.4 });
  });
  test("a wider frame: the slide sits centred between bars", () => {
    // 2000 x 720: the slide is 1280 wide, starting at 360.
    const b = stageBoxOf({ x: 360 / 2000, y: 0, w: 640 / 2000, h: 0.5 }, 2000, 720)!;
    expect(b.x).toBeCloseTo(0);
    expect(b.w).toBeCloseTo(0.5);
    expect(b.y).toBeCloseTo(0);
    expect(b.h).toBeCloseTo(0.5);
  });
  test("a taller frame: bars above and below, and a box beyond the slide is clamped", () => {
    // 1280 x 1000: the slide is 720 high, starting at 140.
    const b = stageBoxOf({ x: 0.5, y: 0, w: 0.25, h: (140 + 360) / 1000 }, 1280, 1000)!;
    expect(b.x).toBeCloseTo(0.5);
    expect(b.y).toBeCloseTo(0);
    expect(b.h).toBeCloseTo(0.5);
    expect(stageBoxOf({ x: 0, y: 0, w: 1, h: 0.1 }, 1280, 1000)).toBeNull();
    expect(stageBoxOf({ x: 0, y: 0, w: 1, h: 1 }, 0, 0)).toBeNull();
  });
  test("the note frames the part and starts with the reason", () => {
    const n = lockNote(2, { x: 0.1, y: 0.2, w: 0.3, h: 0.1 }, "code", "  Make it shorter.  ");
    expect(n.slideIndex).toBe(2);
    expect(n.space).toBe("stage");
    expect(n.comments).toEqual([{ x: 0.1, y: 0.2, text: "This text comes from the slide's layout or data.\nMake it shorter." }]);
    expect(n.strokes[0]!.points).toEqual([[0.1, 0.2], [0.4, 0.2], [0.4, 0.3], [0.1, 0.3], [0.1, 0.2]]);
    expect(lockNote(0, { x: 0, y: 0, w: 1, h: 1 }, "shared").comments[0]!.text.split("\n")).toHaveLength(1);
  });
});

describe("handing a locked part to the assistant", () => {
  test("a locked layout part names its pointer where Point has a word for it", () => {
    expect(lockedPointKind("title")).toBe("title");
    expect(lockedPointKind("bullets.2")).toBe("bullet");
    expect(lockedPointKind("left.bullets.0")).toBe("bullet");
    expect(lockedPointKind("chart")).toBe("chart");
    expect(lockedPointKind("bullets.2.detail")).toBeNull();
    expect(lockedPointKind("stats")).toBeNull();
    expect(lockedPointKind(undefined)).toBeNull();
  });
  test("refusals that send the person to the assistant are known by their words", () => {
    for (const k of LOCK_KEYS) expect(invitesAssistant(LOCK_WORDS[k])).toBe(true);
    expect(invitesAssistant("This slide is built in code. Choose another slide, or ask the assistant.")).toBe(true);
    expect(invitesAssistant("The slide changed just now. Try again in a moment.")).toBe(false);
  });
});

test("beside the button, a refusal's words drop their advice to ask the assistant", () => {
  for (const k of LOCK_KEYS) expect(withoutAsk(LOCK_WORDS[k])).toBe(lockReason(k));
  expect(withoutAsk("This slide is built in code in the deck's main file, so a new slide cannot go after it by hand. Choose another slide, or ask the assistant.")).toBe("This slide is built in code in the deck's main file, so a new slide cannot go after it by hand. Choose another slide.");
  expect(withoutAsk("Text boxes go on slides made from a layout. This slide is built in code: ask the assistant.")).toBe("Text boxes go on slides made from a layout. This slide is built in code.");
  expect(withoutAsk("The slide changed just now. Try again in a moment.")).toBe("The slide changed just now. Try again in a moment.");
});

test("a refused click gives the reason the hover gave for the same part", () => {
  const rich: HitWhat = { kind: "text", target: { kind: "rich", original: "Two depots", nth: 0, of: 1, part: "bullets.0" } } as HitWhat;
  const last = { targets: [part, { kind: "part", part: "bullets.0" } as HitWhat, text], locks: [{ i: 1, why: "partInCode" as const }, { i: 2, why: "elsewhere" as const }] };
  // A text inside a part the hover said is set in code: that reason, not the text's own.
  expect(clickLock(rich, "from-code", last)).toBe("partInCode");
  // The very target the hover named: its reason.
  expect(clickLock(text, "from-code", last)).toBe("elsewhere");
  // Nothing said for it: the refusal's own reason.
  expect(clickLock(part, "from-code", last)).toBe("partInCode");
  expect(clickLock(rich, "from-code", null)).toBe("code");
});

test("a click refused as stale on a part the hover named locked gives that reason; a slide behind its file stays quiet", () => {
  // A chart drawn in code: found nowhere in the file at the size it shows, so the editor
  // refuses its click as stale, and the survey named it locked for that.
  const chart = { kind: "sized", width: 600, height: 400, nth: 0, of: 1 } as HitWhat;
  const last = { targets: [part, chart], locks: [{ i: 1, why: "chartInCode" as const }] };
  expect(clickLock(chart, "stale", last)).toBe("chartInCode");
  expect(lockedStep({ kind: "dashboard", role: "edit", assistantOff: null }, "stale", "chartInCode")).toEqual({ kind: "ask", label: "Ask the assistant", off: null });
  expect(lockedStep({ kind: "dev" }, "stale", "chartInCode")).toEqual({ kind: "note", label: "Note it for your agent" });
  // A text inside a part the hover named locked: the part's reason.
  const rich = { kind: "text", target: { kind: "rich", original: "Two depots", nth: 0, of: 1, part: "bullets.0" } } as HitWhat;
  expect(clickLock(rich, "stale", { targets: [{ kind: "part", part: "bullets.0" }], locks: [{ i: 0, why: "partInCode" }] })).toBe("partInCode");
  // Nothing told for it (or nothing told at all): the slide is behind its file, nothing to say.
  expect(clickLock(chart, "stale", { targets: [chart], locks: [] })).toBeNull();
  expect(clickLock(chart, "stale", null)).toBeNull();
  expect(clickLock(text, "stale", last)).toBeNull();
  expect(clickLock(part, "stale", last)).toBeNull();
});
