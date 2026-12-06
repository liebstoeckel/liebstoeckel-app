import { describe, expect, test } from "bun:test";
import { Awareness, applyAwarenessUpdate, encodeAwarenessUpdate } from "y-protocols/awareness";
import * as Y from "yjs";
import {
  checkClientPresence,
  cleanSlides,
  decodeAwarenessEntries,
  encodeAwarenessEntries,
  folderLabel,
  groupWorkers,
  parseWorkers,
  slidesOfFiles,
  workerTitle,
} from "./presence.ts";

const states = (entries: Array<[number, unknown]>) => new Map<number, unknown>(entries);

describe("parseWorkers", () => {
  test("a person in the dashboard, a local agent in a folder, the hosted assistant", () => {
    const workers = parseWorkers(
      states([
        [1, { user: { id: "u1", name: "Leon", color: "#f00" }, file: "slides/02.mdx", worker: { kind: "person", where: "dashboard", slides: [1] } }],
        [2, { user: { id: "u1", name: "Leon" }, worker: { kind: "agent", agent: "Claude Code", where: "folder", label: "my-deck", slides: [3, 2] } }],
        [3, { assistants: [{ userId: "u2", name: "Ada", slides: [0] }] }],
      ]),
    );
    expect(workers.map((w) => [workerTitle(w), w.kind, w.where, w.label, w.slides])).toEqual([
      ["Ada's assistant", "assistant", "dashboard", null, [0]],
      ["Leon", "person", "dashboard", null, [1]],
      ["Leon's Claude Code", "agent", "folder", "my-deck", [2, 3]],
    ]);
    expect(workers[1]!.file).toBe("slides/02.mdx");
    expect(workers[2]!.file).toBeNull();
  });

  test("one person in two tabs is one worker; the tab that changed last says the slide", () => {
    const updated = new Map([
      [1, 100],
      [2, 200],
    ]);
    const workers = parseWorkers(
      states([
        [1, { user: { id: "u1", name: "Leon" }, worker: { kind: "person", where: "dashboard", slides: [4] } }],
        [2, { user: { id: "u1", name: "Leon" }, worker: { kind: "person", where: "dashboard", slides: [7] } }],
      ]),
      { updated: (c) => updated.get(c) },
    );
    expect(workers).toHaveLength(1);
    expect(workers[0]!.clients).toEqual([1, 2]);
    expect(workers[0]!.slides).toEqual([7]);
  });

  test("old clients: no kind is a person in the dashboard, kind cli a person in an unnamed folder", () => {
    const workers = parseWorkers(
      states([
        [1, { user: { name: "Old page" }, file: "a.mdx" }],
        [2, { user: { name: "Old cli" }, kind: "cli" }],
      ]),
    );
    expect(workers.map((w) => [w.name, w.kind, w.where, w.label, w.file])).toEqual([
      ["Old cli", "person", "folder", null, null],
      ["Old page", "person", "dashboard", null, "a.mdx"],
    ]);
  });

  test("states without a name, junk and a client claiming to be an assistant", () => {
    const workers = parseWorkers(
      states([
        [1, null],
        [2, { user: {} }],
        [3, "x"],
        [4, { user: { name: "Eve" }, worker: { kind: "assistant", where: "dashboard" } }],
      ]),
    );
    // A client's "assistant" kind reads as a person (the server drops such states anyway).
    expect(workers.map((w) => [w.name, w.kind])).toEqual([["Eve", "person"]]);
  });

  test("caps names, folder labels and slides", () => {
    const [w] = parseWorkers(
      states([[1, { user: { name: "x".repeat(200) }, worker: { kind: "agent", agent: "A", where: "folder", label: "/home/leon/secret/" + "y".repeat(100), slides: [-1, 1.5, 3, 3, 99999, "2"] } }]]),
    );
    expect(w!.name).toHaveLength(80);
    expect(w!.label).toBe("y".repeat(60));
    expect(w!.slides).toEqual([3]);
  });

  test("self: this page's client, or any worker of its user", () => {
    const workers = parseWorkers(
      states([
        [1, { user: { id: "u1", name: "Leon" }, worker: { kind: "person", where: "dashboard" } }],
        [2, { user: { id: "u1", name: "Leon" }, worker: { kind: "agent", agent: "Codex", where: "folder", label: "d" } }],
        [3, { user: { id: "u2", name: "Ada" }, worker: { kind: "person", where: "dashboard" } }],
      ]),
      { selfClient: 1, selfUserId: "u1" },
    );
    expect(workers.map((w) => [w.name, w.kind, w.self])).toEqual([
      ["Ada", "person", false],
      ["Leon", "person", true],
      ["Leon", "agent", true],
    ]);
  });
});

test("groupWorkers: one group per user across tabs and places", () => {
  const groups = groupWorkers(
    parseWorkers(
      states([
        [1, { user: { id: "u1", name: "Leon", color: "red" }, worker: { kind: "person", where: "dashboard" } }],
        [2, { user: { id: "u1", name: "Leon" }, worker: { kind: "agent", agent: "Claude Code", where: "folder", label: "d" } }],
        [3, { assistants: [{ userId: "u1", name: "Leon", slides: [] }] }],
        [4, { user: { id: "u2", name: "Ada" }, worker: { kind: "person", where: "dashboard" } }],
      ]),
    ),
  );
  expect(groups.map((g) => [g.name, g.color, g.workers.map((w) => w.kind)])).toEqual([
    ["Ada", null, ["person"]],
    ["Leon", "red", ["person", "agent", "assistant"]],
  ]);
});

test("workerTitle", () => {
  expect(workerTitle({ name: "Leon", kind: "person", agent: null })).toBe("Leon");
  expect(workerTitle({ name: "Leon", kind: "assistant", agent: null })).toBe("Leon's assistant");
  expect(workerTitle({ name: "Leon", kind: "agent", agent: "Claude Code" })).toBe("Leon's Claude Code");
  expect(workerTitle({ name: "James", kind: "agent", agent: "Codex" })).toBe("James' Codex");
});

test("folderLabel keeps the last part only", () => {
  expect(folderLabel("/home/leon/work/acme-q3")).toBe("acme-q3");
  expect(folderLabel("C:\\Users\\leon\\deck\\")).toBe("deck");
  expect(folderLabel("z".repeat(80))).toHaveLength(60);
});

test("cleanSlides", () => {
  expect(cleanSlides([5, 1, 1, -2, 0.5, null, 10_000])).toEqual([1, 5]);
  expect(cleanSlides("3")).toEqual([]);
});

describe("checkClientPresence", () => {
  test("stamps the grant's user id on a state without one", () => {
    expect(checkClientPresence({ user: { name: "Leon" } }, "u1")).toEqual({ state: { user: { name: "Leon", id: "u1" } } });
    expect(checkClientPresence({ user: { name: "Leon", id: "u1" } }, "u1")).toEqual({ state: { user: { name: "Leon", id: "u1" } } });
  });
  test("drops another user's id and anything speaking for a hosted assistant", () => {
    expect(checkClientPresence({ user: { name: "Leon", id: "u2" } }, "u1")).toBeNull();
    expect(checkClientPresence({ assistants: [{ userId: "u1", name: "x", slides: [] }] }, "u1")).toBeNull();
    expect(checkClientPresence({ user: { name: "x" }, worker: { kind: "assistant" } }, "u1")).toBeNull();
    expect(checkClientPresence({ user: { name: "x" }, kind: "assistant" }, "u1")).toBeNull();
  });
  test("a removal passes", () => {
    expect(checkClientPresence(null, "u1")).toEqual({ state: null });
  });
});

test("the codec reads and writes y-protocols' awareness updates", () => {
  const a = new Awareness(new Y.Doc());
  a.setLocalState({ user: { name: "Leön ✓", id: "u1" }, worker: { kind: "person", where: "dashboard", slides: [1] } });
  const update = encodeAwarenessUpdate(a, [a.clientID]);
  const entries = decodeAwarenessEntries(update)!;
  expect(entries).toHaveLength(1);
  expect(entries[0]!.client).toBe(a.clientID);
  expect(entries[0]!.state).toEqual(a.getLocalState());
  expect([...encodeAwarenessEntries(entries)]).toEqual([...update]);

  const b = new Awareness(new Y.Doc());
  applyAwarenessUpdate(b, encodeAwarenessEntries([{ client: 4_294_967_295, clock: 300, state: { user: { name: "big" } } }]), null);
  expect(b.getStates().get(4_294_967_295)).toEqual({ user: { name: "big" } });
  a.destroy();
  b.destroy();
});

test("the codec refuses a broken update", () => {
  expect(decodeAwarenessEntries(new Uint8Array([1, 5]))).toBeNull();
  expect(decodeAwarenessEntries(new Uint8Array([1, 1, 1, 9, 123]))).toBeNull();
  expect(decodeAwarenessEntries(new Uint8Array([]))).toBeNull();
});

test("slidesOfFiles: the slide's own file, else the few slides that use it", () => {
  const map = {
    slides: [
      { file: "slides/01.mdx", uses: ["theme.css"] },
      { file: "slides/02.tsx", uses: ["charts/Bar.tsx", "data/revenue.json", "theme.css"] },
      { file: "slides/03.tsx", uses: ["charts/Bar.tsx", "theme.css"] },
      { file: "slides/04.tsx", uses: ["theme.css"] },
      { file: null, uses: [] },
    ],
  };
  expect(slidesOfFiles(map, ["slides/03.tsx"])).toEqual([2]);
  expect(slidesOfFiles(map, ["data/revenue.json", "slides/01.mdx"])).toEqual([0, 1]);
  expect(slidesOfFiles(map, ["charts/Bar.tsx"])).toEqual([1, 2]);
  expect(slidesOfFiles(map, ["theme.css"])).toEqual([]);
  expect(slidesOfFiles(map, ["index.tsx"])).toEqual([]);
  expect(slidesOfFiles(null, ["slides/01.mdx"])).toEqual([]);
});
