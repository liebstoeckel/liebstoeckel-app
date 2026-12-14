import { describe, expect, test } from "bun:test";
import { type DevBackend, cleanDeckMessage, createDevProtocol } from "./protocol";
import type { RestoreResult } from "./snapshot";
import { type AnnotationStore, emptyStore } from "./store";
import { lockNote, lockReason } from "./edit/locked";

// The /__dev protocol over an in-memory backend: no filesystem, no Bun.serve.
// Proves the handler is host-independent and pins the lifecycle the drawer
// and the agent rely on.

interface MemoryBackend extends DevBackend {
  store: AnnotationStore;
  /** Insertion order doubles as dispatch order. */
  snapshots: Map<string, string[]>;
  created: Map<string, string[]>;
  /** Failures the next restore of that batch reports. */
  failures: Map<string, RestoreResult["failures"]>;
  restored: string[];
  stopped: boolean;
}

function memoryBackend(initial: AnnotationStore = emptyStore()): MemoryBackend {
  const backend: MemoryBackend = {
    deckDir: "/deck",
    store: initial,
    snapshots: new Map(),
    created: new Map(),
    failures: new Map(),
    restored: [],
    stopped: false,
    authorize: (url, body) => (body?.token ?? url.searchParams.get("token")) === "tok",
    loadStore: () => backend.store,
    saveStore: (s) => {
      backend.store = s;
    },
    resolveSlides: () => ["slides/01.mdx", "slides/02.mdx", "slides/03.mdx", "slides/04.mdx", "slides/05.mdx"],
    entryFile: () => "main.tsx",
    writeScreenshot: (id) => `${id}.png`,
    screenshotRef: (name) => `/deck/.liebstoeckel/dev/screenshots/${name}`,
    takeSnapshot: (batchId, files) => {
      backend.snapshots.set(batchId, files);
    },
    batchesAfter: (batchId) => {
      const ids = [...backend.snapshots.keys()];
      const at = ids.indexOf(batchId);
      return at === -1 ? [] : ids.slice(at + 1);
    },
    recordCreated: (batchId, files) => {
      const known = backend.snapshots.get(batchId) ?? [];
      backend.created.set(batchId, files.filter((f) => !known.includes(f)));
    },
    restoreSnapshot: (batchId): RestoreResult | null => {
      const files = backend.snapshots.get(batchId);
      if (!files) return null;
      backend.restored.push(batchId);
      return { restored: files, failures: backend.failures.get(batchId) ?? [], skipped: [] };
    },
    removeSnapshot: (batchId) => {
      backend.snapshots.delete(batchId);
    },
    onStop: () => {
      backend.stopped = true;
    },
  };
  return backend;
}

const BASE = "http://dev.local";

function get(path: string): Request {
  return new Request(`${BASE}${path}`);
}

function post(path: string, body: Record<string, unknown>, token = "tok"): Request {
  return new Request(`${BASE}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ token, ...body }),
  });
}

async function body<T>(res: Response | null): Promise<T> {
  return (await res!.json()) as T;
}

describe("routing and auth", () => {
  test("non-/__dev paths are not handled; ping is public; the rest needs authorization", async () => {
    const p = createDevProtocol(memoryBackend());
    expect(await p.handleDevRequest(get("/index.html"))).toBeNull();
    expect((await p.handleDevRequest(get("/__dev/ping")))!.status).toBe(200);
    expect((await p.handleDevRequest(get("/__dev/state")))!.status).toBe(401);
    expect((await p.handleDevRequest(get("/__dev/poll?token=nope")))!.status).toBe(401);
    expect((await p.handleDevRequest(post("/__dev/dispatch", {}, "nope")))!.status).toBe(401);
    p.stop();
  });
});

describe("lifecycle", () => {
  test("annotate -> dispatch -> poll (lease) -> reply done -> revert", async () => {
    const backend = memoryBackend();
    const p = createDevProtocol(backend, { leaseMs: 60_000 });

    expect((await p.handleDevRequest(post("/__dev/dispatch", {})))!.status).toBe(400);

    const saved = await body<{ entry: { id: string; slide: { sourceFile: string | null } } }>(
      await p.handleDevRequest(post("/__dev/annotations", { slideIndex: 1, comments: [{ x: 0, y: 0, text: "t" }] })),
    );
    const id = saved.entry.id;
    expect(saved.entry.slide.sourceFile).toBe("slides/02.mdx");

    const png = new Request(`${BASE}/__dev/screenshot?token=tok&id=${id}`, {
      method: "POST",
      headers: { "Content-Type": "image/png" },
      body: new Uint8Array(8),
    });
    expect((await p.handleDevRequest(png))!.status).toBe(200);
    expect(backend.store.entries[id]!.screenshot).toBe(`${id}.png`);

    expect(p.agentPolling()).toBe(false);
    const dispatched = await body<{ batchId: string; agentPolling: boolean }>(
      await p.handleDevRequest(post("/__dev/dispatch", {})),
    );
    expect(dispatched.agentPolling).toBe(false);
    expect(backend.snapshots.get(dispatched.batchId)).toEqual(["slides/02.mdx"]);
    expect(backend.store.entries[id]!.status).toBe("dispatched");

    const event = await body<{ type: string; id: string; deckDir: string; annotations: Array<{ screenshotPath: string }>; _instructions: string }>(
      await p.handleDevRequest(get("/__dev/poll?token=tok&timeout=1000")),
    );
    expect(event.type).toBe("apply");
    expect(event.id).toBe(dispatched.batchId);
    expect(event.deckDir).toBe("/deck");
    // Leased and unacknowledged: the agent is working, not polling.
    expect(p.agentBusy()).toBe(true);
    expect((await body<{ agentBusy: boolean }>(await p.handleDevRequest(get("/__dev/state?token=tok")))).agentBusy).toBe(true);
    expect(event.annotations[0]!.screenshotPath).toBe(`/deck/.liebstoeckel/dev/screenshots/${id}.png`);
    expect(event._instructions).toContain(`--reply ${dispatched.batchId} done`);

    // Leased: the next poll parks and times out instead of redelivering.
    const parked = p.handleDevRequest(get("/__dev/poll?token=tok&timeout=50"));
    expect(p.agentPolling()).toBe(true);
    expect((await body<{ type: string }>(await parked)).type).toBe("timeout");
    expect(p.agentPolling()).toBe(false);

    const bad = await p.handleDevRequest(post("/__dev/poll", { id: dispatched.batchId, type: "done", data: { applied: ["ghost"], files: [], notes: [] } }));
    expect(bad!.status).toBe(400);
    const unknown = await p.handleDevRequest(post("/__dev/poll", { id: "nope", type: "done", data: { applied: [], files: [], notes: [] } }));
    expect(unknown!.status).toBe(404);

    const done = await p.handleDevRequest(post("/__dev/poll", { id: dispatched.batchId, type: "done", data: { applied: [id], files: ["slides/02.mdx"], notes: [] } }));
    expect(done!.status).toBe(200);
    expect(backend.store.entries[id]!.status).toBe("applied");
    expect(p.agentBusy()).toBe(false);

    expect((await p.handleDevRequest(post("/__dev/revert", { batchId: "missing" })))!.status).toBe(404);
    const reverted = await body<{ restored: string[] }>(await p.handleDevRequest(post("/__dev/revert", { batchId: dispatched.batchId })));
    expect(reverted.restored).toEqual(["slides/02.mdx"]);
    expect(backend.restored).toEqual([dispatched.batchId]);
    expect(backend.snapshots.has(dispatched.batchId)).toBe(false);
    expect(backend.store.entries[id]!.status).toBe("open");
    p.stop();
  });

  test("a parked poll receives the dispatch the moment it happens; error replies reopen", async () => {
    const backend = memoryBackend();
    const p = createDevProtocol(backend);
    await p.handleDevRequest(post("/__dev/annotations", { slideIndex: 0 }));
    const waiting = p.handleDevRequest(get("/__dev/poll?token=tok&timeout=5000"));
    await Promise.resolve();
    expect(p.agentPolling()).toBe(true);
    const dispatched = await body<{ batchId: string; agentPolling: boolean }>(await p.handleDevRequest(post("/__dev/dispatch", {})));
    expect(dispatched.agentPolling).toBe(true);
    expect((await body<{ id: string }>(await waiting)).id).toBe(dispatched.batchId);

    const id = Object.keys(backend.store.entries)[0]!;
    await p.handleDevRequest(post("/__dev/poll", { id: dispatched.batchId, type: "error", message: "could not parse" }));
    expect(backend.store.entries[id]!.status).toBe("open");
    // The snapshot stays so a half-applied failure can still be reverted,
    // and the created set is sealed at the error reply like at a done reply.
    expect(backend.snapshots.has(dispatched.batchId)).toBe(true);
    expect(backend.created.has(dispatched.batchId)).toBe(true);
    expect((await p.handleDevRequest(post("/__dev/revert", { batchId: dispatched.batchId })))!.status).toBe(200);
    expect(backend.restored).toEqual([dispatched.batchId]);
    p.stop();
  });

  test("dispatched entries from a previous run are requeued on construction", async () => {
    const backend = memoryBackend({
      version: 1,
      entries: {
        a: {
          id: "a",
          slide: { index: 0, sourceFile: "slides/01.mdx" },
          comments: [],
          strokes: [],
          screenshot: null,
          status: "dispatched",
          batchId: "oldbatch",
          createdAt: 1,
          updatedAt: 1,
        },
      },
    });
    const p = createDevProtocol(backend);
    const event = await body<{ type: string; id: string }>(await p.handleDevRequest(get("/__dev/poll?token=tok&timeout=1000")));
    expect(event).toMatchObject({ type: "apply", id: "oldbatch" });
    p.stop();
  });

  test("stop resolves parked polls with exit and notifies the backend once", async () => {
    const backend = memoryBackend();
    const p = createDevProtocol(backend);
    const waiting = p.handleDevRequest(get("/__dev/poll?token=tok&timeout=5000"));
    await Promise.resolve();
    p.stop();
    p.stop();
    expect((await body<{ type: string }>(await waiting)).type).toBe("exit");
    // The host teardown is deferred so the exit responses can leave first.
    expect(backend.stopped).toBe(false);
    await Bun.sleep(150);
    expect(backend.stopped).toBe(true);
  });

  test("presence lingers for a grace period after a reply, delivery does not", async () => {
    const backend = memoryBackend();
    const p = createDevProtocol(backend, { leaseMs: 60_000, presenceGraceMs: 200 });
    await p.handleDevRequest(post("/__dev/annotations", { slideIndex: 0, comments: [{ x: 0.1, y: 0.1, text: "hi" }] }));
    const dispatched = await body<{ batchId: string }>(await p.handleDevRequest(post("/__dev/dispatch", {})));
    const event = await body<{ id: string }>(await p.handleDevRequest(get("/__dev/poll?token=tok&timeout=50")));
    expect(event.id).toBe(dispatched.batchId);
    await p.handleDevRequest(post("/__dev/poll", { id: event.id, type: "done", data: { applied: [], files: [], notes: [] } }));
    // No poll is parked, yet the sidebar still sees an agent for a moment.
    expect(p.agentPolling()).toBe(false);
    expect((await body<{ agentPolling: boolean }>(await p.handleDevRequest(get("/__dev/state?token=tok")))).agentPolling).toBe(true);
    // A dispatch in that window is staged, not delivered: presence is cosmetic.
    await p.handleDevRequest(post("/__dev/annotations", { slideIndex: 0, comments: [{ x: 0.2, y: 0.2, text: "again" }] }));
    expect((await body<{ agentPolling: boolean }>(await p.handleDevRequest(post("/__dev/dispatch", {})))).agentPolling).toBe(false);
    await new Promise((r) => setTimeout(r, 300));
    expect((await body<{ agentPolling: boolean }>(await p.handleDevRequest(get("/__dev/state?token=tok")))).agentPolling).toBe(false);
    p.stop();
  });

  test("a poll whose client went away stops counting as a present agent", async () => {
    const backend = memoryBackend();
    const p = createDevProtocol(backend);
    const ctrl = new AbortController();
    const waiting = p.handleDevRequest(new Request(`${BASE}/__dev/poll?token=tok&timeout=5000`, { signal: ctrl.signal }));
    await Promise.resolve();
    expect(p.agentPolling()).toBe(true);
    ctrl.abort();
    expect(p.agentPolling()).toBe(false);
    await p.handleDevRequest(post("/__dev/annotations", { slideIndex: 0, comments: [{ x: 0.1, y: 0.1, text: "hi" }] }));
    const dispatched = await body<{ agentPolling: boolean }>(await p.handleDevRequest(post("/__dev/dispatch", {})));
    expect(dispatched.agentPolling).toBe(false);
    // The batch was not leased to the dead socket: a fresh poll gets it at once.
    const event = await body<{ type: string }>(await p.handleDevRequest(get("/__dev/poll?token=tok&timeout=500")));
    expect(event.type).toBe("apply");
    p.stop();
    void waiting;
  });

  test("re-saving an entry an agent is working on is refused", async () => {
    const backend = memoryBackend();
    const p = createDevProtocol(backend);
    const saved = await body<{ entry: { id: string } }>(
      await p.handleDevRequest(post("/__dev/annotations", { slideIndex: 0, comments: [{ x: 0.1, y: 0.1, text: "hi" }] })),
    );
    const dispatched = await body<{ batchId: string }>(await p.handleDevRequest(post("/__dev/dispatch", {})));
    const res = await p.handleDevRequest(post("/__dev/annotations", { id: saved.entry.id, slideIndex: 0, comments: [] }));
    expect(res!.status).toBe(409);
    expect((await body<{ batchId: string }>(res)).batchId).toBe(dispatched.batchId);
    expect(backend.store.entries[saved.entry.id]!.status).toBe("dispatched");
    p.stop();
  });
});

describe("a note for the agent on a locked part", () => {
  test("pinned once, written over with the author's words, and handed to the agent on Send with the reason first", async () => {
    const backend = memoryBackend();
    const p = createDevProtocol(backend, { leaseMs: 60_000 });
    const note = lockNote(2, { x: 0.1, y: 0.2, w: 0.3, h: 0.1 }, "partInCode");
    const first = await body<{ entry: { id: string } }>(await p.handleDevRequest(post("/__dev/annotations", note)));
    const id = first.entry.id;
    // The author adds what they want: the same entry, not a second one.
    await p.handleDevRequest(post("/__dev/annotations", { id, ...lockNote(2, { x: 0.1, y: 0.2, w: 0.3, h: 0.1 }, "partInCode", "Make it two lines.") }));
    expect(Object.keys(backend.store.entries)).toEqual([id]);
    const entry = backend.store.entries[id]!;
    expect(entry.slide).toEqual({ index: 2, sourceFile: "slides/03.mdx" });
    expect(entry.space).toBe("stage");
    expect(entry.strokes).toHaveLength(1);
    await p.handleDevRequest(post("/__dev/dispatch", {}));
    const event = await body<{ annotations: Array<{ id: string; comments: Array<{ x: number; y: number; text: string }>; space?: string }> }>(await p.handleDevRequest(get("/__dev/poll?token=tok&timeout=1000")));
    const got = event.annotations.find((a) => a.id === id)!;
    expect(got.comments[0]!.text.split("\n")).toEqual([lockReason("partInCode"), "Make it two lines."]);
    expect(got.comments[0]!.x).toBe(0.1);
    expect(got.comments[0]!.y).toBe(0.2);
    p.stop();
  });
});

describe("slide requests", () => {
  test("requests chained at the same position take consecutive indices and arrive in order", async () => {
    const backend = memoryBackend();
    const p = createDevProtocol(backend);
    const add = async (description: string) =>
      (await body<{ entry: { id: string; slide: { index: number } } }>(
        await p.handleDevRequest(post("/__dev/annotations", { kind: "add-slide", request: { after: 1, description } })),
      )).entry;
    const first = await add("first");
    await Bun.sleep(2);
    const second = await add("second");
    await Bun.sleep(2);
    const third = await add("third");
    expect([first.slide.index, second.slide.index, third.slide.index]).toEqual([2, 3, 4]);

    // Dismissing the middle one closes the gap.
    await p.handleDevRequest(post("/__dev/annotation-status", { id: second.id, status: "dismissed" }));
    expect(backend.store.entries[third.id]!.slide.index).toBe(3);

    const dispatched = await body<{ batchId: string }>(await p.handleDevRequest(post("/__dev/dispatch", {})));
    const event = await body<{ annotations: Array<{ id: string; slide: { index: number } }>; _instructions: string }>(
      await p.handleDevRequest(get("/__dev/poll?token=tok&timeout=500")),
    );
    expect(event.annotations.map((a) => [a.id, a.slide.index])).toEqual([[first.id, 2], [third.id, 3]]);
    expect(event._instructions).toContain("in the order listed");
    void dispatched;
    p.stop();
  });

  test("requests at different positions count the inserts before them; applying re-bases the rest", async () => {
    const backend = memoryBackend();
    const p = createDevProtocol(backend);
    const add = async (after: number, description: string) =>
      (await body<{ entry: { id: string; slide: { index: number } } }>(
        await p.handleDevRequest(post("/__dev/annotations", { kind: "add-slide", request: { after, description } })),
      )).entry;
    // Created later but positioned earlier: the chain orders by position, not creation.
    const late = await add(3, "after slide 4");
    await Bun.sleep(2);
    const early = await add(1, "after slide 2");
    // Inserting at 2 first moves the original slide 3 to 4, so "after 3" is index 5, not 4.
    expect(backend.store.entries[early.id]!.slide.index).toBe(2);
    expect(backend.store.entries[late.id]!.slide.index).toBe(5);

    const dispatched = await body<{ batchId: string }>(await p.handleDevRequest(post("/__dev/dispatch", {})));
    const event = await body<{ annotations: Array<{ id: string; slide: { index: number } }>; _instructions: string }>(
      await p.handleDevRequest(get("/__dev/poll?token=tok&timeout=500")),
    );
    expect(event.annotations.map((a) => [a.id, a.slide.index])).toEqual([[early.id, 2], [late.id, 5]]);
    expect(event._instructions).toContain("at index 2");
    expect(event._instructions).toContain("at index 5");

    // Only the first one applied: the second still names the original slide 3,
    // which now sits at 4, so its `after` moves and its index stays 5.
    await p.handleDevRequest(post("/__dev/poll", { id: dispatched.batchId, type: "done", data: { applied: [early.id], files: ["main.tsx"], notes: [] } }));
    const remaining = backend.store.entries[late.id]!;
    expect(remaining.status).toBe("open");
    expect(remaining.request).toEqual({ after: 4, description: "after slide 4" });
    expect(remaining.slide.index).toBe(5);
    p.stop();
  });

  test("a request in flight keeps the index the agent was told; later requests count it and re-base from what was inserted", async () => {
    // Deck: s0 s1 s2 (+ more). R1 "after 0" is dispatched; while the agent
    // holds it, R2 "first" and R3 "after 1" are added. R1 must still be
    // inserted at 1 (the agent's copy), and after R1 lands R3 must sit after
    // the original slide 1, which is now at 2.
    const backend = memoryBackend();
    const p = createDevProtocol(backend, { leaseMs: 60_000 });
    const add = async (after: number, description: string) =>
      (await body<{ entry: { id: string; slide: { index: number } } }>(
        await p.handleDevRequest(post("/__dev/annotations", { kind: "add-slide", request: { after, description } })),
      )).entry;
    const r1 = await add(0, "R1");
    expect(r1.slide.index).toBe(1);
    const dispatched = await body<{ batchId: string }>(await p.handleDevRequest(post("/__dev/dispatch", {})));
    const event = await body<{ annotations: Array<{ id: string; slide: { index: number } }> }>(
      await p.handleDevRequest(get("/__dev/poll?token=tok&timeout=500")),
    );
    expect(event.annotations).toEqual([{ id: r1.id, slide: { index: 1, sourceFile: null } }].map((a) => expect.objectContaining(a)));

    await Bun.sleep(2);
    const r2 = await add(-1, "R2");
    await Bun.sleep(2);
    const r3 = await add(1, "R3");
    // R2 takes 0; R1 is frozen at 1 (not pushed to 2); R3 counts both: 1 + 1 + 2.
    expect(backend.store.entries[r2.id]!.slide.index).toBe(0);
    expect(backend.store.entries[r1.id]!.slide.index).toBe(1);
    expect(backend.store.entries[r3.id]!.slide.index).toBe(4);
    expect(backend.store.entries[r1.id]!.request!.after).toBe(0);

    await p.handleDevRequest(post("/__dev/poll", { id: dispatched.batchId, type: "done", data: { applied: [r1.id], files: ["main.tsx"], notes: [] } }));
    // Inserted at 1: R3's "after 1" now names index 2; R2's "first" is unaffected.
    expect(backend.store.entries[r3.id]!.request!.after).toBe(2);
    expect(backend.store.entries[r2.id]!.request!.after).toBe(-1);
    expect(backend.store.entries[r2.id]!.slide.index).toBe(0);
    expect(backend.store.entries[r3.id]!.slide.index).toBe(4);
    // Final deck once both land: R2 s0 R1 s1 R3 s2.
    const next = await body<{ batchId: string }>(await p.handleDevRequest(post("/__dev/dispatch", {})));
    const second = await body<{ annotations: Array<{ id: string; slide: { index: number } }> }>(
      await p.handleDevRequest(get("/__dev/poll?token=tok&timeout=500")),
    );
    expect(second.annotations.map((a) => [a.id, a.slide.index])).toEqual([[r2.id, 0], [r3.id, 4]]);
    void next;
    p.stop();
  });

  test("a request chained below an in-flight one at the same position lands after it, across batches", async () => {
    // R1 "after slide 1" is with the agent (index 1). The user queues R2 at
    // the same position: the sidebar shows it below R1's ghost (index 2).
    // After R1 lands at 1, R2 must still go to 2, not slip in front of R1.
    const backend = memoryBackend();
    const p = createDevProtocol(backend, { leaseMs: 60_000 });
    const add = async (after: number, description: string) =>
      (await body<{ entry: { id: string; slide: { index: number } } }>(
        await p.handleDevRequest(post("/__dev/annotations", { kind: "add-slide", request: { after, description } })),
      )).entry;
    const r1 = await add(0, "R1");
    const b1 = await body<{ batchId: string }>(await p.handleDevRequest(post("/__dev/dispatch", {})));
    await p.handleDevRequest(get("/__dev/poll?token=tok&timeout=500"));
    await Bun.sleep(2);
    const r2 = await add(0, "R2");
    expect(backend.store.entries[r2.id]!.slide.index).toBe(2);
    await p.handleDevRequest(post("/__dev/poll", { id: b1.batchId, type: "done", data: { applied: [r1.id], files: ["main.tsx"], notes: [] } }));
    expect(backend.store.entries[r2.id]!.request!.after).toBe(1);
    expect(backend.store.entries[r2.id]!.slide.index).toBe(2);
    const b2 = await body<{ batchId: string }>(await p.handleDevRequest(post("/__dev/dispatch", {})));
    const event = await body<{ annotations: Array<{ id: string; slide: { index: number } }>; _instructions: string }>(
      await p.handleDevRequest(get("/__dev/poll?token=tok&timeout=500")),
    );
    expect(event.annotations.map((a) => [a.id, a.slide.index])).toEqual([[r2.id, 2]]);
    expect(event._instructions).toContain("right after slide 2");
    void b2;
    p.stop();
  });

  test("dispatch is refused while a staged batch waits for an agent (its snapshot would predate this one)", async () => {
    const backend = memoryBackend();
    const p = createDevProtocol(backend, { leaseMs: 60_000 });
    const save = async (text: string) =>
      (await body<{ entry: { id: string } }>(
        await p.handleDevRequest(post("/__dev/annotations", { slideIndex: 1, comments: [{ x: 0, y: 0, text }] })),
      )).entry.id;
    const a = await save("a");
    const b1 = await body<{ batchId: string }>(await p.handleDevRequest(post("/__dev/dispatch", {})));
    // Nobody polled: the batch is staged, not leased.
    expect(p.agentBusy()).toBe(false);
    const b = await save("b");
    const refused = await p.handleDevRequest(post("/__dev/dispatch", {}));
    expect(refused!.status).toBe(409);
    expect(await body<{ error: string; batchId: string }>(refused)).toMatchObject({ error: "batch_pending", batchId: b1.batchId });
    expect(backend.store.entries[b]!.status).toBe("open");
    expect(backend.snapshots.size).toBe(1);
    // Picked up and answered: the next batch may go.
    await p.handleDevRequest(get("/__dev/poll?token=tok&timeout=500"));
    expect((await p.handleDevRequest(post("/__dev/dispatch", {})))!.status).toBe(409);
    await p.handleDevRequest(post("/__dev/poll", { id: b1.batchId, type: "done", data: { applied: [a], files: [], notes: [] } }));
    expect((await p.handleDevRequest(post("/__dev/dispatch", {})))!.status).toBe(200);
    // Reverting the later batch leaves the earlier one's applied state intact, because it was applied first.
    p.stop();
  });

  test("validation, entry-file snapshot, created files recorded on reply, event fields", async () => {
    const backend = memoryBackend();
    const p = createDevProtocol(backend);
    expect((await p.handleDevRequest(post("/__dev/annotations", { kind: "add-slide", request: { after: 0 } })))!.status).toBe(400);
    expect((await p.handleDevRequest(post("/__dev/annotations", { kind: "add-slide", request: { after: -2, description: "x" } })))!.status).toBe(400);
    // Past the last slide of a known deck (5 slides here).
    const past = await p.handleDevRequest(post("/__dev/annotations", { kind: "add-slide", request: { after: 5, description: "x" } }));
    expect(past!.status).toBe(400);
    expect((await body<{ error: string }>(past)).error).toBe("request_after_out_of_range");
    expect((await p.handleDevRequest(post("/__dev/annotations", { slideIndex: -1 })))!.status).toBe(400);
    expect((await p.handleDevRequest(post("/__dev/annotations", { slideIndex: 1.5 })))!.status).toBe(400);
    expect((await p.handleDevRequest(post("/__dev/annotations", { kind: "explode", slideIndex: 0 })))!.status).toBe(400);
    const reserved = await p.handleDevRequest(post("/__dev/annotations", { kind: "move-slide", slideIndex: 0 }));
    expect((await body<{ error: string }>(reserved)).error).toBe("kind_not_implemented");

    const saved = await body<{ entry: { id: string; kind: string; slide: { index: number; sourceFile: null }; request: { after: number; description: string } } }>(
      await p.handleDevRequest(post("/__dev/annotations", { kind: "add-slide", request: { after: 0, description: "  a pie chart  " } })),
    );
    expect(saved.entry.kind).toBe("add-slide");
    expect(saved.entry.slide).toEqual({ index: 1, sourceFile: null });
    expect(saved.entry.request).toEqual({ after: 0, description: "a pie chart" });

    const dispatched = await body<{ batchId: string }>(await p.handleDevRequest(post("/__dev/dispatch", {})));
    expect(backend.snapshots.get(dispatched.batchId)).toEqual(["main.tsx"]);

    const event = await body<{ annotations: Array<{ kind?: string; request?: unknown }>; _instructions: string }>(
      await p.handleDevRequest(get("/__dev/poll?token=tok&timeout=500")),
    );
    expect(event.annotations[0]!.kind).toBe("add-slide");
    expect(event.annotations[0]!.request).toEqual({ after: 0, description: "a pie chart" });
    expect(event._instructions).toContain("create a NEW slide right after slide 1");
    expect(event._instructions).toContain("index 1");

    await p.handleDevRequest(post("/__dev/poll", { id: dispatched.batchId, type: "done", data: { applied: [saved.entry.id], files: ["slides/03-pie.mdx", "main.tsx"], notes: [] } }));
    expect(backend.created.get(dispatched.batchId)).toEqual(["slides/03-pie.mdx"]);
    expect(backend.store.entries[saved.entry.id]!.status).toBe("applied");
    p.stop();
  });
});


describe("hardening", () => {
  test("a duplicate done reply is refused instead of reopening applied entries", async () => {
    const backend = memoryBackend();
    const p = createDevProtocol(backend, { leaseMs: 60_000 });
    const saved = await body<{ entry: { id: string } }>(
      await p.handleDevRequest(post("/__dev/annotations", { slideIndex: 1, comments: [{ x: 0, y: 0, text: "t" }] })),
    );
    const id = saved.entry.id;
    const dispatched = await body<{ batchId: string }>(await p.handleDevRequest(post("/__dev/dispatch", {})));
    await p.handleDevRequest(get("/__dev/poll?token=tok&timeout=1000"));
    const done = { id: dispatched.batchId, type: "done", data: { applied: [id], files: [], notes: [] } };
    expect((await p.handleDevRequest(post("/__dev/poll", done)))!.status).toBe(200);
    expect(backend.store.entries[id]!.status).toBe("applied");
    // The agent retries the reply: refused, and the entry stays applied.
    const dup = await p.handleDevRequest(post("/__dev/poll", { ...done, data: { applied: [], files: [], notes: [] } }));
    expect(dup!.status).toBe(409);
    expect((await body<{ error: string }>(dup)).error).toBe("batch_already_resolved");
    expect(backend.store.entries[id]!.status).toBe("applied");
    p.stop();
  });

  test("dispatch is refused while an agent holds a lease (the snapshot would capture its half-applied work)", async () => {
    const backend = memoryBackend();
    const p = createDevProtocol(backend, { leaseMs: 60_000 });
    await p.handleDevRequest(post("/__dev/annotations", { slideIndex: 1, comments: [{ x: 0, y: 0, text: "a" }] }));
    const b1 = await body<{ batchId: string }>(await p.handleDevRequest(post("/__dev/dispatch", {})));
    await p.handleDevRequest(get("/__dev/poll?token=tok&timeout=1000"));
    const b = await body<{ entry: { id: string } }>(
      await p.handleDevRequest(post("/__dev/annotations", { slideIndex: 0, comments: [{ x: 0, y: 0, text: "b" }] })),
    );
    const refused = await p.handleDevRequest(post("/__dev/dispatch", {}));
    expect(refused!.status).toBe(409);
    expect((await body<{ error: string }>(refused)).error).toBe("agent_busy");
    expect(backend.store.entries[b.entry.id]!.status).toBe("open");
    expect(backend.snapshots.size).toBe(1);
    const aId = Object.values(backend.store.entries).find((e) => e.batchId === b1.batchId)!.id;
    await p.handleDevRequest(post("/__dev/poll", { id: b1.batchId, type: "done", data: { applied: [aId], files: [], notes: [] } }));
    expect((await p.handleDevRequest(post("/__dev/dispatch", {})))!.status).toBe(200);
    p.stop();
  });

  test("a dispatched entry cannot be dismissed or reopened from the sidebar", async () => {
    const backend = memoryBackend();
    const p = createDevProtocol(backend, { leaseMs: 60_000 });
    const saved = await body<{ entry: { id: string } }>(
      await p.handleDevRequest(post("/__dev/annotations", { slideIndex: 1, comments: [{ x: 0, y: 0, text: "a" }] })),
    );
    const b1 = await body<{ batchId: string }>(await p.handleDevRequest(post("/__dev/dispatch", {})));
    for (const status of ["dismissed", "open"]) {
      const res = await p.handleDevRequest(post("/__dev/annotation-status", { id: saved.entry.id, status }));
      expect(res!.status).toBe(409);
      expect(await body<{ error: string; batchId: string }>(res)).toEqual({ error: "entry_dispatched", batchId: b1.batchId });
    }
    expect(backend.store.entries[saved.entry.id]!.status).toBe("dispatched");
    p.stop();
  });

  test("a revert with restore failures keeps the entries applied and the snapshot on disk for a retry", async () => {
    const backend = memoryBackend();
    const p = createDevProtocol(backend);
    await p.handleDevRequest(post("/__dev/annotations", { slideIndex: 1 }));
    const id = Object.keys(backend.store.entries)[0]!;
    const dispatched = await body<{ batchId: string }>(await p.handleDevRequest(post("/__dev/dispatch", {})));
    await p.handleDevRequest(get("/__dev/poll?token=tok&timeout=1000"));
    await p.handleDevRequest(post("/__dev/poll", { id: dispatched.batchId, type: "done", data: { applied: [id], files: [], notes: [] } }));

    backend.failures.set(dispatched.batchId, [{ file: "slides/02.mdx", message: "EBUSY" }]);
    const failed = await p.handleDevRequest(post("/__dev/revert", { batchId: dispatched.batchId }));
    expect(failed!.status).toBe(500);
    expect((await body<{ error: string; failures: unknown[] }>(failed)).error).toBe("revert_incomplete");
    expect(backend.store.entries[id]!.status).toBe("applied");
    expect(backend.snapshots.has(dispatched.batchId)).toBe(true);

    backend.failures.delete(dispatched.batchId);
    expect((await p.handleDevRequest(post("/__dev/revert", { batchId: dispatched.batchId })))!.status).toBe(200);
    expect(backend.store.entries[id]!.status).toBe("open");
    expect(backend.snapshots.has(dispatched.batchId)).toBe(false);
    p.stop();
  });

  test("reverting an older batch reopens every batch dispatched after it", async () => {
    const backend = memoryBackend();
    const p = createDevProtocol(backend, { leaseMs: 60_000 });
    const round = async (text: string) => {
      const saved = await body<{ entry: { id: string } }>(
        await p.handleDevRequest(post("/__dev/annotations", { slideIndex: 1, comments: [{ x: 0, y: 0, text }] })),
      );
      const { batchId } = await body<{ batchId: string }>(await p.handleDevRequest(post("/__dev/dispatch", {})));
      await p.handleDevRequest(get("/__dev/poll?token=tok&timeout=500"));
      await p.handleDevRequest(post("/__dev/poll", { id: batchId, type: "done", data: { applied: [saved.entry.id], files: [], notes: [] } }));
      return { id: saved.entry.id, batchId };
    };
    const a = await round("a");
    const b = await round("b");
    const c = await round("c");
    const reverted = await body<{ reopenedBatches: string[] }>(await p.handleDevRequest(post("/__dev/revert", { batchId: b.batchId })));
    expect(reverted.reopenedBatches).toEqual([c.batchId]);
    expect(backend.restored).toEqual([b.batchId]);
    expect(backend.store.entries[a.id]!.status).toBe("applied");
    expect(backend.store.entries[b.id]!.status).toBe("open");
    expect(backend.store.entries[c.id]!.status).toBe("open");
    expect(backend.snapshots.has(a.batchId)).toBe(true);
    expect(backend.snapshots.has(b.batchId)).toBe(false);
    expect(backend.snapshots.has(c.batchId)).toBe(false);
    p.stop();
  });

  test("poll?timeout=0 is a probe that returns at once", async () => {
    const p = createDevProtocol(memoryBackend());
    const started = Date.now();
    const event = await body<{ type: string }>(await p.handleDevRequest(get("/__dev/poll?token=tok&timeout=0")));
    expect(event.type).toBe("timeout");
    expect(Date.now() - started).toBeLessThan(100);
    p.stop();
  });

  test("revert is refused while an agent holds a lease (whole-tree restore would wipe its work)", async () => {
    const backend = memoryBackend();
    const p = createDevProtocol(backend, { leaseMs: 60_000 });
    const a = await body<{ entry: { id: string } }>(
      await p.handleDevRequest(post("/__dev/annotations", { slideIndex: 1, comments: [{ x: 0, y: 0, text: "a" }] })),
    );
    const b1 = await body<{ batchId: string }>(await p.handleDevRequest(post("/__dev/dispatch", {})));
    await p.handleDevRequest(get("/__dev/poll?token=tok&timeout=1000"));
    await p.handleDevRequest(post("/__dev/poll", { id: b1.batchId, type: "done", data: { applied: [a.entry.id], files: [], notes: [] } }));
    // A second batch is now with the agent.
    await p.handleDevRequest(post("/__dev/annotations", { slideIndex: 0, comments: [{ x: 0, y: 0, text: "b" }] }));
    const b2 = await body<{ batchId: string }>(await p.handleDevRequest(post("/__dev/dispatch", {})));
    await p.handleDevRequest(get("/__dev/poll?token=tok&timeout=1000"));
    expect(p.agentBusy()).toBe(true);
    const refused = await p.handleDevRequest(post("/__dev/revert", { batchId: b1.batchId }));
    expect(refused!.status).toBe(409);
    expect((await body<{ error: string }>(refused)).error).toBe("agent_busy");
    expect(backend.restored).toEqual([]);
    // After the agent replies, revert works again.
    const bId = Object.values(backend.store.entries).find((e) => e.batchId === b2.batchId)!.id;
    await p.handleDevRequest(post("/__dev/poll", { id: b2.batchId, type: "done", data: { applied: [bId], files: [], notes: [] } }));
    expect((await p.handleDevRequest(post("/__dev/revert", { batchId: b1.batchId })))!.status).toBe(200);
    p.stop();
  });
});

describe("deck log and notices", () => {
  test("a deck warning is cleaned, handed to the host once per window, and polled once without a reply", async () => {
    const logged: Array<{ level: string; message: string }> = [];
    let now = 1_000_000;
    const realNow = Date.now;
    Date.now = () => now;
    try {
      const p = createDevProtocol(memoryBackend(), { onDeckLog: (e) => logged.push(e), logRepeatMs: 30_000 });
      const raw = '[liebstoeckel] brand "nocturn" is not defined\u001b[31m, so\nthe deck renders without theme tokens.';
      expect((await p.handleDevRequest(post("/__dev/log", { level: "warn", message: raw }, "nope")))!.status).toBe(401);
      expect((await p.handleDevRequest(post("/__dev/log", { level: "info", message: "x" })))!.status).toBe(400);
      expect((await p.handleDevRequest(post("/__dev/log", { level: "warn", message: "  " })))!.status).toBe(400);
      expect((await p.handleDevRequest(post("/__dev/log", { level: "warn", message: raw })))!.status).toBe(200);
      // A reload repeats it at once: neither the terminal nor the agent hears it twice.
      expect(await body<{ repeated?: boolean }>(await p.handleDevRequest(post("/__dev/log", { level: "warn", message: raw })))).toMatchObject({ repeated: true });
      const cleaned = 'brand "nocturn" is not defined [31m, so the deck renders without theme tokens.';
      expect(logged).toEqual([{ level: "warn", message: cleaned }]);

      const event = await body<{ id: string; type: string; level: string; message: string; _instructions: string }>(
        await p.handleDevRequest(get("/__dev/poll?token=tok&timeout=0")),
      );
      expect(event).toMatchObject({ type: "deck_log", level: "warn", message: cleaned });
      expect(event.id).toMatch(/^[a-f0-9]{8}$/);
      // The page's text never becomes part of the instructions.
      expect(event._instructions).toStartWith("No reply");
      expect(event._instructions).not.toContain("nocturn");
      // Delivered once, not leased: nobody is busy and the next poll is empty.
      expect(p.agentBusy()).toBe(false);
      expect((await body<{ type: string }>(await p.handleDevRequest(get("/__dev/poll?token=tok&timeout=0")))).type).toBe("timeout");

      // After the window the same problem counts as new (it came back after a fix).
      now += 30_001;
      await p.handleDevRequest(post("/__dev/log", { level: "warn", message: raw }));
      expect(logged).toHaveLength(2);
      p.stop();
    } finally {
      Date.now = realNow;
    }
  });

  test("an oversized log body is refused", async () => {
    const p = createDevProtocol(memoryBackend());
    const res = await p.handleDevRequest(post("/__dev/log", { level: "error", message: "x".repeat(20_000) }));
    expect(res!.status).toBe(413);
    p.stop();
  });

  test("notices and batches arrive in order, and a waiting notice never blocks Send", async () => {
    const p = createDevProtocol(memoryBackend(), { leaseMs: 60_000 });
    p.notify({ type: "plugin_status", ok: false, problems: [{ plugin: "bun-plugin-tailwind", message: "cannot be found" }], fix: "run bun install" });
    await p.handleDevRequest(post("/__dev/annotations", { slideIndex: 0, comments: [{ x: 0, y: 0, text: "t" }] }));
    // The staged notice is not a batch: dispatch goes through.
    const dispatched = await body<{ batchId: string }>(await p.handleDevRequest(post("/__dev/dispatch", {})));
    expect(dispatched.batchId).toBeString();
    await p.handleDevRequest(post("/__dev/log", { level: "error", message: "[liebstoeckel] later" }));

    const first = await body<{ type: string; ok: boolean; _instructions: string }>(await p.handleDevRequest(get("/__dev/poll?token=tok&timeout=0")));
    expect(first).toMatchObject({ type: "plugin_status", ok: false });
    expect(first._instructions).toContain("fix");
    const second = await body<{ type: string; id: string }>(await p.handleDevRequest(get("/__dev/poll?token=tok&timeout=0")));
    expect(second).toMatchObject({ type: "apply", id: dispatched.batchId });
    // The batch is leased; the notice behind it still reaches the next poll.
    const third = await body<{ type: string; message: string }>(await p.handleDevRequest(get("/__dev/poll?token=tok&timeout=0")));
    expect(third).toMatchObject({ type: "deck_log", message: "later" });
    // A notice needs no reply; replying to the batch still works as before.
    const reply = await p.handleDevRequest(post("/__dev/poll", { id: dispatched.batchId, type: "error", message: "gave up" }));
    expect(reply!.status).toBe(200);
    p.stop();
  });

  test("a parked poll receives a notice the moment it is queued", async () => {
    const p = createDevProtocol(memoryBackend());
    const parked = p.handleDevRequest(get("/__dev/poll?token=tok&timeout=5000"));
    p.notify({ type: "plugin_status", ok: true, problems: [] });
    const event = await body<{ type: string; ok: boolean; _instructions: string }>(await parked);
    expect(event).toMatchObject({ type: "plugin_status", ok: true });
    expect(event._instructions).toContain("no longer lists Bun plugins");
    p.stop();
  });

  test("cleanDeckMessage drops control characters and the tag, and caps the length", () => {
    expect(cleanDeckMessage("[liebstoeckel] a\u0007b\u009bc")).toBe("a b c");
    expect(cleanDeckMessage("x".repeat(5000))).toHaveLength(4000);
  });
});

describe("hand edits (Edit mode)", () => {
  const MDX = "# Hello deck\n\nA code-first deck engine.\n";
  function editable() {
    const files: Record<string, string> = { "slides/01.mdx": MDX, "main.tsx": "export {}" };
    const backend: MemoryBackend = {
      ...memoryBackend(),
      readSource: (rel) => files[rel] ?? null,
      writeSource: (rel, text) => {
        files[rel] = text;
      },
      slideFiles: (i) => (i === 0 ? { file: "slides/01.mdx", uses: [] } : null),
    };
    return { files, p: createDevProtocol(backend, { leaseMs: 60_000 }) };
  }
  const target = (text: string, source = MDX) => ({ kind: "stamp", file: "slides/01.mdx", from: source.indexOf(text), to: source.indexOf(text) + text.length, exact: true, original: text });

  test("marks: the texts that still hold their layout's words, and an emptied text's removal; then ops take a text in and out", async () => {
    const BULLETS = `import { BulletsSlide } from "@liebstoeckel/components";\n\nexport default () => <BulletsSlide kicker="" title="Title" bullets={["Real point"]} />;\n`;
    const files: Record<string, string> = { "slides/01.tsx": BULLETS };
    const backend: MemoryBackend = {
      ...memoryBackend(),
      resolveSlides: () => ["slides/01.tsx", null],
      readSource: (rel) => files[rel] ?? null,
      writeSource: (rel, text) => {
        files[rel] = text;
      },
      slideFiles: (i) => (i === 0 ? { file: "slides/01.tsx", uses: [] } : null),
    };
    const p = createDevProtocol(backend, { leaseMs: 60_000 });
    const edit = async (b: Record<string, unknown>) => body<Record<string, unknown>>(await p.handleDevRequest(post("/__dev/edit", b)));
    expect(await edit({ action: "marks" })).toEqual({
      ok: true,
      slides: [
        { slide: 0, placeholders: [{ part: "title", text: "Title" }], empty: [{ op: "remove", path: "kicker" }] },
        { slide: 1, placeholders: [], empty: [] },
      ],
    });
    expect(await edit({ action: "marks", slideIndex: "x" })).toMatchObject({ ok: false, code: "invalid" });
    expect(await edit({ action: "ops", slideIndex: 0, request: { kind: "ops", ops: [{ op: "remove", path: "kicker" }] } })).toMatchObject({ ok: true });
    expect(files["slides/01.tsx"]).not.toContain("kicker");
    expect(await edit({ action: "ops", slideIndex: 0, request: { kind: "ops", ops: [{ op: "insert", attr: "kicker" }] } })).toMatchObject({ ok: true, selection: { path: "kicker", text: { from: 0, to: 22, expect: "A word above the title" } } });
    expect(await edit({ action: "ops", slideIndex: 0, request: { kind: "ops", ops: [{ op: "set", path: "notes", value: "Say hi." }] } })).toMatchObject({ ok: true });
    expect(files["slides/01.tsx"]).toContain('export const notes = "Say hi.";');
    p.stop();
  });

  test("hit, ops and undo go through the file on disk; a stale undo is refused", async () => {
    const { files, p } = editable();
    expect(await body(await p.handleDevRequest(post("/__dev/edit", { action: "hit", slideIndex: 0, what: { kind: "text", target: target("Hello deck") } })))).toEqual({ kind: "text", ok: true, marks: true });
    expect(await body(await p.handleDevRequest(post("/__dev/edit", { action: "hit", slideIndex: 3, what: { kind: "text", target: target("Hello deck") } })))).toMatchObject({ ok: false, code: "not-on-slide" });
    const done = await body<{ ok: boolean; file: string; inverse: unknown[] }>(
      await p.handleDevRequest(post("/__dev/edit", { action: "ops", slideIndex: 0, request: { kind: "text", commit: { changes: [{ target: target("Hello deck"), now: "Hello slide" }] } } })),
    );
    expect(done).toMatchObject({ ok: true, file: "slides/01.mdx" });
    expect(files["slides/01.mdx"]).toBe("# Hello slide\n\nA code-first deck engine.\n");
    // A second commit worked out against the old text is refused, the file stays.
    expect(await body(await p.handleDevRequest(post("/__dev/edit", { action: "ops", slideIndex: 0, request: { kind: "text", commit: { changes: [{ target: target("Hello deck"), now: "x" }] } } })))).toMatchObject({ ok: false, code: "stale" });
    expect(files["slides/01.mdx"]).toContain("Hello slide");
    // Undo: the inverse, checked against the file.
    expect(await body(await p.handleDevRequest(post("/__dev/edit", { action: "ops", undo: { file: done.file, splices: done.inverse } })))).toMatchObject({ ok: true });
    expect(files["slides/01.mdx"]).toBe(MDX);
    expect(await body(await p.handleDevRequest(post("/__dev/edit", { action: "ops", undo: { file: done.file, splices: done.inverse } })))).toMatchObject({ ok: false, code: "stale" });
    expect((await p.handleDevRequest(post("/__dev/edit", { action: "hit", slideIndex: 0, what: { kind: "text", target: target("Hello deck") } }, "nope")))!.status).toBe(401);
    // Two actions only; an undo's splices are never a request.
    for (const action of ["check", "commit", "splices", "layout", "part-change", "block-options"]) expect(await body(await p.handleDevRequest(post("/__dev/edit", { action, slideIndex: 0, file: "slides/01.mdx", splices: [{ from: 0, to: 1, expect: "#", insert: "x" }] })))).toMatchObject({ ok: false, code: "invalid" });
    expect(await body(await p.handleDevRequest(post("/__dev/edit", { action: "ops", slideIndex: 0, request: { kind: "splices", file: "slides/01.mdx", splices: [{ from: 0, to: 1, expect: "#", insert: "x" }] } })))).toMatchObject({ ok: false, code: "invalid" });
    expect(files["slides/01.mdx"]).toBe(MDX);
    p.stop();
  });

  test("undo of a deletion after an outside change above it is refused, the file untouched", async () => {
    const { files, p } = editable();
    const edit = async (b: Record<string, unknown>) => body<{ ok: boolean; file: string; inverse: unknown[]; code?: string }>(await p.handleDevRequest(post("/__dev/edit", b)));
    // "Hello " deleted from the heading by typing.
    const done = await edit({ action: "ops", slideIndex: 0, request: { kind: "text", commit: { changes: [{ target: target("Hello deck"), now: "deck" }] } } });
    expect(done).toMatchObject({ ok: true, file: "slides/01.mdx" });
    expect(files["slides/01.mdx"]).toBe("# deck\n\nA code-first deck engine.\n");
    // The agent (or an IDE save) puts a line above it: the old offset now lies elsewhere.
    const outside = `{/* note */}\n${files["slides/01.mdx"]}`;
    files["slides/01.mdx"] = outside;
    expect(await edit({ action: "ops", undo: { file: done.file, splices: done.inverse } })).toMatchObject({ ok: false, code: "stale" });
    expect(files["slides/01.mdx"]).toBe(outside);
    // A Revert to the text before the deletion: refused too, never "Hello Hello".
    files["slides/01.mdx"] = MDX;
    expect(await edit({ action: "ops", undo: { file: done.file, splices: done.inverse } })).toMatchObject({ ok: false, code: "stale" });
    expect(files["slides/01.mdx"]).toBe(MDX);
    p.stop();
  });

  test("ops on an MDX file on disk: a block moved and deleted by its stamp, a list item cut in two by Enter, each undone", async () => {
    const { files, p } = editable();
    const src = "# Hello deck\n\nFirst.\n\n- One two\n- Three\n";
    files["slides/01.mdx"] = src;
    const edit = (b: Record<string, unknown>) => p.handleDevRequest(post("/__dev/edit", { slideIndex: 0, ...b }));
    const block = (text: string, kind: "block" | "item" = "block", source = files["slides/01.mdx"]!) => ({ kind, file: "slides/01.mdx", from: source.indexOf(text), to: source.indexOf(text) + text.length });
    expect(await body(await edit({ action: "hit", what: { ...block("First."), tag: "p" } }))).toEqual({ kind: "block", ok: true, options: { up: true, down: true, remove: true }, why: null });
    const down = await body<{ ok: boolean; file: string; inverse: unknown[]; select: { from: number; to: number; kind: string } }>(await edit({ action: "ops", request: { kind: "block", target: block("First."), action: "down" } }));
    expect(files["slides/01.mdx"]).toBe("# Hello deck\n\n- One two\n- Three\n\nFirst.\n");
    expect(files["slides/01.mdx"]!.slice(down.select.from, down.select.to)).toBe("First.");
    expect(down.select.kind).toBe("block");
    expect(await body(await edit({ action: "ops", undo: { file: down.file, splices: down.inverse } }))).toMatchObject({ ok: true });
    expect(files["slides/01.mdx"]).toBe(src);
    // A stamp that names no block, an action it does not know: refused, the file stays.
    expect(await body(await edit({ action: "ops", request: { kind: "block", target: { ...block("First."), to: 3 }, action: "down" } }))).toMatchObject({ ok: false });
    expect(await body(await edit({ action: "ops", request: { kind: "block", target: block("First."), action: "sideways" } }))).toMatchObject({ ok: false, code: "invalid" });
    expect(files["slides/01.mdx"]).toBe(src);
    const del = await body<{ ok: boolean; file: string; inverse: unknown[] }>(await edit({ action: "ops", request: { kind: "block", target: block("- Three", "item"), action: "delete" } }));
    expect(files["slides/01.mdx"]).toBe("# Hello deck\n\nFirst.\n\n- One two\n");
    await edit({ action: "ops", undo: { file: del.file, splices: del.inverse } });
    // Enter in a list item: checked first (it takes the list keys), then the typed words
    // and the key as one change.
    const one = { kind: "stamp", file: "slides/01.mdx", from: src.indexOf("One two"), to: src.indexOf("One two") + 7, exact: true, original: "One two" };
    expect(await body(await edit({ action: "hit", what: { kind: "text", target: one } }))).toEqual({ kind: "text", ok: true, marks: true, list: "item" });
    const split = await body<{ ok: boolean; file: string; inverse: unknown[]; list: { done: boolean; selection: { at: { kind: string } } } }>(await edit({ action: "ops", request: { kind: "text", commit: { changes: [{ target: one, now: "One two" }], list: { key: "split", at: 3 } } } }));
    expect(files["slides/01.mdx"]).toBe("# Hello deck\n\nFirst.\n\n- One\n- two\n- Three\n");
    expect(split.list).toMatchObject({ done: true, selection: { path: "block.2.item.1", at: { kind: "item" } } });
    await edit({ action: "ops", undo: { file: split.file, splices: split.inverse } });
    expect(files["slides/01.mdx"]).toBe(src);
    p.stop();
  });

  test("drag and resize: a block is wrapped in a Box, moved again by its numbers, and undone through the file", async () => {
    const { files, p } = editable();
    const at = MDX.indexOf("A code-first");
    const t = { kind: "block", file: "slides/01.mdx", from: at, to: at + "A code-first deck engine.".length };
    const moved = await body<{ ok: boolean; file: string; inverse: unknown[]; select: { from: number; to: number } }>(await p.handleDevRequest(post("/__dev/edit", { action: "ops", slideIndex: 0, request: { kind: "drag", target: t, change: { dx: 40, dy: 0 } } })));
    expect(moved).toMatchObject({ ok: true, file: "slides/01.mdx" });
    expect(files["slides/01.mdx"]).toBe("# Hello deck\n\n<Box x={40}>\n\nA code-first deck engine.\n\n</Box>\n");
    const again = await body(await p.handleDevRequest(post("/__dev/edit", { action: "ops", slideIndex: 0, request: { kind: "drag", target: { kind: "block", file: "slides/01.mdx", ...moved.select }, change: { dx: 8, dy: 0, w: 400 } } })));
    expect(again).toMatchObject({ ok: true });
    expect(files["slides/01.mdx"]).toContain("<Box x={48} w={400}>");
    // Numbers out of bounds never reach the planner.
    expect(await body(await p.handleDevRequest(post("/__dev/edit", { action: "ops", slideIndex: 0, request: { kind: "drag", target: t, change: { dx: 0.5, dy: 0 } } })))).toMatchObject({ ok: false, code: "invalid" });
    expect(await body(await p.handleDevRequest(post("/__dev/edit", { action: "ops", undo: { file: "slides/01.mdx", splices: (again as { inverse: unknown[] }).inverse } })))).toMatchObject({ ok: true });
    expect(await body(await p.handleDevRequest(post("/__dev/edit", { action: "ops", undo: { file: moved.file, splices: moved.inverse } })))).toMatchObject({ ok: true });
    expect(files["slides/01.mdx"]).toBe(MDX);
    p.stop();
  });

  test("words selected while typing: their clip with their marks as the file has them, and nothing written", async () => {
    const TSX = `import { BulletsSlide } from "@liebstoeckel/components";\n\nexport default () => <BulletsSlide title="Plan" bullets={["Open [**two**]{tone=accent} depots"]} />;\n`;
    const files: Record<string, string> = { "slides/02.tsx": TSX };
    const p = createDevProtocol(
      { ...memoryBackend(), readSource: (rel) => files[rel] ?? null, writeSource: (rel, text) => void (files[rel] = text), slideFiles: (i) => (i === 0 ? { file: "slides/02.tsx", uses: [] } : null) },
      { leaseMs: 60_000 },
    );
    const target = { kind: "rich", original: "Open two depots", nth: 0, of: 1, part: "bullets.0" };
    const words = (b: Record<string, unknown>) => p.handleDevRequest(post("/__dev/edit", { action: "words", slideIndex: 0, target, a: 5, b: 15, ...b }));
    expect(await body(await words({}))).toEqual({ ok: true, clip: { kind: "text", lines: ["[**two**]{tone=accent} depots"] } });
    // A text the file no longer shows that way: no clip (the browser copies the words).
    expect(await body(await words({ target: { ...target, original: "Open three depots" } }))).toEqual({ ok: true, clip: null });
    expect(await body(await words({ target: { kind: "literal", original: "Open", nth: 0, of: 1 } }))).toMatchObject({ ok: false, code: "invalid" });
    expect(await body(await words({ a: -1 }))).toMatchObject({ ok: false, code: "invalid" });
    expect(await body(await words({ slideIndex: 4 }))).toMatchObject({ ok: false, code: "invalid" });
    expect(files["slides/02.tsx"]).toBe(TSX);
    p.stop();
  });

  test("a big-number figure: part-options shows it as the file states it, part-change types it, undone through the file", async () => {
    const TSX = `import { BigStatSlide } from "@liebstoeckel/components";\n\nexport default () => <BigStatSlide stats={[{ value: 40, label: "more orders" }]} />;\n`;
    const files: Record<string, string> = { "slides/02.tsx": TSX };
    const p = createDevProtocol(
      { ...memoryBackend(), readSource: (rel) => files[rel] ?? null, writeSource: (rel, text) => void (files[rel] = text), slideFiles: (i) => (i === 0 ? { file: "slides/02.tsx", uses: [] } : null) },
      { leaseMs: 60_000 },
    );
    expect(await body(await p.handleDevRequest(post("/__dev/edit", { action: "hit", slideIndex: 0, what: { kind: "part", part: "stat.0" } })))).toMatchObject({ ok: true, part: { noun: "figure 1", figure: { text: "40" } } });
    const done = await body<{ ok: boolean; file: string; inverse: unknown[] }>(await p.handleDevRequest(post("/__dev/edit", { action: "ops", slideIndex: 0, request: { kind: "part", part: "stat.0", change: { kind: "figure", text: "45%" } } })));
    expect(done).toMatchObject({ ok: true, file: "slides/02.tsx" });
    expect(files["slides/02.tsx"]).toContain(`{ value: 45, suffix: "%", label: "more orders" }`);
    // Text a bar would never send is refused before it is planned.
    expect(await body(await p.handleDevRequest(post("/__dev/edit", { action: "ops", slideIndex: 0, request: { kind: "part", part: "stat.0", change: { kind: "figure", text: "4\n5" } } })))).toMatchObject({ ok: false, code: "invalid" });
    expect(await body(await p.handleDevRequest(post("/__dev/edit", { action: "ops", undo: { file: done.file, splices: done.inverse } })))).toMatchObject({ ok: true });
    expect(files["slides/02.tsx"]).toBe(TSX);
    p.stop();
  });

  test("list ops: a bullet added, moved and deleted on disk with its override renumbered, each undone through the file; refused while an agent holds a batch", async () => {
    const TSX = `import { BulletsSlide } from "@liebstoeckel/components";\n\nexport default () => <BulletsSlide title="Plan" bullets={["One", "Two"]} parts={{ "bullets.1": { tone: "accent" } }} />;\n`;
    const files: Record<string, string> = { "slides/02.tsx": TSX };
    const p = createDevProtocol(
      { ...memoryBackend(), readSource: (rel) => files[rel] ?? null, writeSource: (rel, text) => void (files[rel] = text), slideFiles: (i) => (i === 0 ? { file: "slides/02.tsx", uses: [] } : null) },
      { leaseMs: 60_000 },
    );
    const ops = (op: unknown) => p.handleDevRequest(post("/__dev/edit", { action: "ops", slideIndex: 0, request: { kind: "list", op } }));
    expect(await body(await p.handleDevRequest(post("/__dev/edit", { action: "hit", slideIndex: 0, what: { kind: "part", part: "bullets.0" } })))).toMatchObject({ ok: true, part: { list: { list: "bullets", index: 0, count: 2, noun: "bullet" } } });
    const added = await body<{ ok: boolean; file: string; inverse: unknown[]; selection: unknown }>(await ops({ op: "insert", list: "bullets", index: 1 }));
    expect(added).toMatchObject({ ok: true, file: "slides/02.tsx", selection: { path: "bullets.1", text: { from: 0, to: 9, expect: "New point" } } });
    expect(files["slides/02.tsx"]).toContain(`bullets={["One", "New point", "Two"]} parts={{ "bullets.2": { tone: "accent" } }}`);
    expect(await body(await p.handleDevRequest(post("/__dev/edit", { action: "ops", undo: { file: added.file, splices: added.inverse } })))).toMatchObject({ ok: true });
    expect(files["slides/02.tsx"]).toBe(TSX);
    const moved = await body<{ ok: boolean; inverse: unknown[] }>(await ops({ op: "move", path: "bullets.1", to: { list: "bullets", index: 0 } }));
    expect(files["slides/02.tsx"]).toContain(`bullets={["Two", "One"]} parts={{ "bullets.0": { tone: "accent" } }}`);
    expect(await body(await p.handleDevRequest(post("/__dev/edit", { action: "ops", undo: { file: "slides/02.tsx", splices: moved.inverse } })))).toMatchObject({ ok: true });
    expect(await body(await ops({ op: "remove", path: "bullets.0" }))).toMatchObject({ ok: true, selection: { path: "bullets.0" } });
    expect(await body(await ops({ op: "remove", path: "bullets.0" }))).toMatchObject({ ok: false, code: "invalid" });
    // Only the known shapes: a value of its own in a request is never written.
    expect(await body(await ops({ op: "insert", list: "bullets", index: 0, value: "${x}" }))).toMatchObject({ ok: true });
    expect(files["slides/02.tsx"]).not.toContain("${x}");
    expect(await body(await ops({ op: "set", path: "title", value: "x" }))).toMatchObject({ ok: false, code: "invalid" });
    await p.handleDevRequest(post("/__dev/annotations", { slideIndex: 0, comments: [{ x: 0, y: 0, text: "t" }] }));
    await p.handleDevRequest(post("/__dev/dispatch", {}));
    await p.handleDevRequest(get("/__dev/poll?token=tok&timeout=1000"));
    const before = files["slides/02.tsx"];
    expect(await body(await ops({ op: "insert", list: "bullets", index: 0 }))).toMatchObject({ ok: false, code: "busy" });
    expect(files["slides/02.tsx"]).toBe(before);
    p.stop();
  });

  test("list keys while typing: check says a bullet takes them, a commit with Enter writes the text and the new bullet as one edit on disk", async () => {
    const TSX = `import { BulletsSlide } from "@liebstoeckel/components";\n\nexport default () => <BulletsSlide title="Plan" bullets={["One", "Two"]} />;\n`;
    const files: Record<string, string> = { "slides/02.tsx": TSX };
    const p = createDevProtocol(
      { ...memoryBackend(), readSource: (rel) => files[rel] ?? null, writeSource: (rel, text) => void (files[rel] = text), slideFiles: (i) => (i === 0 ? { file: "slides/02.tsx", uses: [] } : null) },
      { leaseMs: 60_000 },
    );
    const rich = (original: string, part?: string) => ({ kind: "rich", original, nth: 0, of: 1, ...(part ? { part } : {}) });
    expect(await body(await p.handleDevRequest(post("/__dev/edit", { action: "hit", slideIndex: 0, what: { kind: "text", target: rich("One") } })))).toEqual({ kind: "text", ok: true, marks: true, list: "item" });
    expect(await body(await p.handleDevRequest(post("/__dev/edit", { action: "hit", slideIndex: 0, what: { kind: "text", target: rich("Plan") } })))).toEqual({ kind: "text", ok: true, marks: true });
    const split = await body<{ ok: boolean; inverse: unknown[]; list: unknown }>(await p.handleDevRequest(post("/__dev/edit", { action: "ops", slideIndex: 0, request: { kind: "text", commit: { changes: [{ target: rich("One"), now: "One more" }], list: { key: "split", at: 4 } } } })));
    expect(split).toMatchObject({ ok: true, list: { done: true, selection: { path: "bullets.1", text: { from: 0, to: 0, expect: "more" } } } });
    expect(split.inverse.length).toBe(1);
    expect(files["slides/02.tsx"]).toContain(`bullets={["One ", "more", "Two"]}`);
    // The new empty bullet's text is found by its part.
    await p.handleDevRequest(post("/__dev/edit", { action: "ops", slideIndex: 0, request: { kind: "text", commit: { changes: [{ target: rich("Two"), now: "Two" }], list: { key: "split", at: 3 } } } }));
    expect(files["slides/02.tsx"]).toContain(`bullets={["One ", "more", "Two", ""]}`);
    expect(await body(await p.handleDevRequest(post("/__dev/edit", { action: "ops", slideIndex: 0, request: { kind: "text", commit: { changes: [{ target: rich("", "bullets.3"), now: "Three" }] } } })))).toMatchObject({ ok: true });
    expect(files["slides/02.tsx"]).toContain(`bullets={["One ", "more", "Two", "Three"]}`);
    // Tab on the first bullet: the text is saved, the key says why not.
    expect(await body(await p.handleDevRequest(post("/__dev/edit", { action: "ops", slideIndex: 0, request: { kind: "text", commit: { changes: [{ target: rich("One "), now: "One" }], list: { key: "indent", at: 0 } } } })))).toMatchObject({ ok: true, list: { done: false, words: "The first bullet has no bullet above it to go under." } });
    expect(files["slides/02.tsx"]).toContain(`bullets={["One", "more"`);
    p.stop();
  });

  test("refused while an agent holds a batch", async () => {
    const { files, p } = editable();
    await p.handleDevRequest(post("/__dev/annotations", { slideIndex: 0, comments: [{ x: 0, y: 0, text: "t" }] }));
    await p.handleDevRequest(post("/__dev/dispatch", {}));
    await p.handleDevRequest(get("/__dev/poll?token=tok&timeout=1000"));
    expect(p.agentBusy()).toBe(true);
    const r = await body<{ ok: boolean; code: string; words: string }>(
      await p.handleDevRequest(post("/__dev/edit", { action: "ops", slideIndex: 0, request: { kind: "text", commit: { changes: [{ target: target("Hello deck"), now: "Hello slide" }] } } })),
    );
    expect(r).toMatchObject({ ok: false, code: "busy" });
    expect(r.words).toContain("agent");
    expect(files["slides/01.mdx"]).toBe(MDX);
    p.stop();
  });
});

describe("the UI's event stream", () => {
  test("names the deck files that changed on disk", async () => {
    const p = createDevProtocol(memoryBackend());
    const res = await p.handleDevRequest(get("/__dev/events?token=tok"));
    expect(res!.status).toBe(200);
    const reader = res!.body!.getReader();
    const next = async () => new TextDecoder().decode((await reader.read()).value);
    expect(await next()).toContain('"connected"');
    p.deckChanged([]);
    p.deckChanged(["slides/02.tsx"]);
    expect(await next()).toBe(`data: ${JSON.stringify({ type: "deck_changed", files: ["slides/02.tsx"] })}\n\n`);
    await reader.cancel();
    p.stop();
  });
});
