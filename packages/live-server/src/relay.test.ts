import { test, expect, describe } from "bun:test";
import * as Y from "yjs";
import { Hub, withoutUnknownDeletes } from "./relay";
import { tombstoneUpdate } from "./tombstone";

describe("Hub (Yjs relay)", () => {
  test("newcomers get full state; updates broadcast to others, not the sender", () => {
    const hub = new Hub();
    const aMsgs: Uint8Array[] = [];
    const bMsgs: Uint8Array[] = [];
    const a = hub.join((d) => aMsgs.push(d));
    const b = hub.join((d) => bMsgs.push(d));
    expect(hub.size).toBe(2);
    expect(aMsgs.length).toBe(1); // full-state on join
    expect(bMsgs.length).toBe(1);

    // an update produced elsewhere, fed in via peer A
    const ext = new Y.Doc();
    ext.getMap("plugin:poll").set("x", 1);
    const update = Y.encodeStateAsUpdate(ext);

    const aBefore = aMsgs.length;
    const bBefore = bMsgs.length;
    a.recv(update);

    expect(hub.doc.getMap("plugin:poll").get("x")).toBe(1); // applied to shared doc
    expect(bMsgs.length).toBe(bBefore + 1); // broadcast to B
    expect(aMsgs.length).toBe(aBefore); // not echoed to sender
  });

  test("late joiner receives state containing prior changes", () => {
    const hub = new Hub();
    const a = hub.join(() => {});
    const ext = new Y.Doc();
    ext.getMap("plugin:poll").set("votes", "loaded");
    a.recv(Y.encodeStateAsUpdate(ext));

    const cMsgs: Uint8Array[] = [];
    hub.join((d) => cMsgs.push(d));
    const mirror = new Y.Doc();
    Y.applyUpdate(mirror, cMsgs[0]!);
    expect(mirror.getMap("plugin:poll").get("votes")).toBe("loaded");
  });

  test("a malformed update from a peer is ignored, not thrown", () => {
    const hub = new Hub();
    const a = hub.join(() => {});
    expect(() => a.recv(new Uint8Array([1, 2, 3, 255, 99, 7]))).not.toThrow();
    // the relay still works afterward
    const ext = new Y.Doc();
    ext.getMap("plugin:poll").set("ok", true);
    a.recv(Y.encodeStateAsUpdate(ext));
    expect(hub.doc.getMap("plugin:poll").get("ok")).toBe(true);
  });

  test("a peer whose send throws is dropped; others still receive the update", () => {
    const hub = new Hub();
    let aCalls = 0;
    hub.join(() => {
      aCalls++;
      if (aCalls > 1) throw new Error("dead socket"); // join ok, later broadcast throws
    });
    const cMsgs: Uint8Array[] = [];
    hub.join((d) => cMsgs.push(d));
    expect(hub.size).toBe(2);

    const ext = new Y.Doc();
    ext.getMap("m").set("k", 1);
    Y.applyUpdate(hub.doc, Y.encodeStateAsUpdate(ext)); // origin=undefined → broadcast to all

    expect(hub.doc.getMap("m").get("k")).toBe(1);
    expect(cMsgs.length).toBeGreaterThanOrEqual(2); // c still got the broadcast despite a throwing
    expect(hub.size).toBe(1); // a was dropped
  });

  test("keepalive sends benign no-op frames to peers", async () => {
    const hub = new Hub({ keepaliveMs: 20 });
    const msgs: Uint8Array[] = [];
    hub.join((d) => msgs.push(d)); // full-state on join
    await Bun.sleep(80);
    expect(msgs.length).toBeGreaterThan(1); // received keepalives
    const mirror = new Y.Doc();
    expect(() => Y.applyUpdate(mirror, msgs[msgs.length - 1]!)).not.toThrow();
    expect(mirror.getMap("x").size).toBe(0); // keepalive mutates nothing
    hub.destroy();
  });

  test("leave removes the peer", () => {
    const hub = new Hub();
    const a = hub.join(() => {});
    expect(hub.size).toBe(1);
    a.leave();
    expect(hub.size).toBe(0);
  });
});

describe("Hub snapshot/seed round-trip (re-provision continuity)", () => {
  test("seed restores a prior snapshot's doc state into a fresh Hub", () => {
    const a = new Hub();
    const local = new Y.Doc();
    local.getMap("deck").set("index", 7);
    local.getMap("plugin:poll").set("votes", 3);
    a.join(() => {}).recv(new Uint8Array(Y.encodeStateAsUpdate(local)));
    const snap = a.snapshot();
    a.destroy();

    // a brand-new Hub on a "new pod" seeded from the snapshot carries the same state, // the audience's poll/Q&A survives a re-provision.
    const b = new Hub();
    b.seed(snap);
    const out = new Y.Doc();
    Y.applyUpdate(out, b.snapshot());
    expect(out.getMap("deck").get("index")).toBe(7);
    expect(out.getMap("plugin:poll").get("votes")).toBe(3);
    b.destroy();
  });
});

describe("Hub, refused audience updates", () => {
  const scope = { pluginFields: new Map([["poll", new Set(["votes"])]]), wholeRoots: new Set<string>() };

  /** An enforced hub with the presenter's poll already in it, and a viewer joined. */
  function setup(rate?: { capacity: number; refillPerSec: number }, admit?: () => boolean) {
    const hub = new Hub({ audience: { scope, rate, admit } });
    const presenter = new Y.Doc();
    presenter.getMap("plugin:poll").set("question", "Best?");
    presenter.getMap("nav").set("slide", 1);
    hub.join(() => {}).recv(Y.encodeStateAsUpdate(presenter));
    const drops: Array<[string, boolean]> = [];
    const toViewer: Uint8Array[] = [];
    const peer = hub.join((d) => toViewer.push(d), "audience", {
      owner: "viewer-1",
      onDrop: (reason, { tombstoned }) => drops.push([reason, tombstoned]),
    });
    const viewer = new Y.Doc();
    Y.applyUpdate(viewer, toViewer[0]!);
    const frames: Uint8Array[] = [];
    viewer.on("update", (u: Uint8Array) => frames.push(u));
    const votes = () => (hub.doc.getMap("plugin:poll").get("votes") as Y.Map<string> | undefined)?.toJSON();
    const vote = (k: string, v: string) =>
      viewer.transact(() => {
        const poll = viewer.getMap("plugin:poll");
        let m = poll.get("votes") as Y.Map<string> | undefined;
        if (!m) poll.set("votes", (m = new Y.Map()));
        m.set(k, v);
      });
    return { hub, peer, viewer, frames, drops, votes, vote };
  }

  test("a rate drop reports `rate` and ignores the peer until it reconnects; the resync then applies", () => {
    const { hub, peer, viewer, frames, drops, votes, vote } = setup({ capacity: 1, refillPerSec: 0 });
    vote("a", "A");
    vote("b", "B");
    peer.recv(frames[0]!);
    peer.recv(frames[1]!); // over the limit
    expect(drops).toEqual([["rate", false]]);
    expect(votes()).toEqual({ a: "A" });
    // on the same connection nothing more is read
    vote("c", "C");
    peer.recv(frames[2]!);
    expect(votes()).toEqual({ a: "A" });
    // the reconnect (the same client, so the same owner) resends the whole state in one update
    peer.leave();
    const again = hub.join(() => {}, "audience", { owner: "viewer-1" });
    again.recv(Y.encodeStateAsUpdate(viewer));
    expect(votes()).toEqual({ a: "A", b: "B", c: "C" });
  });

  test("an out-of-scope write is never applied, and the viewer's later votes still arrive", () => {
    const { hub, peer, viewer, frames, drops, votes, vote } = setup();
    vote("a", "A");
    viewer.getMap("nav").set("slide", 99); // presenter-only
    vote("a", "B");
    for (const f of frames) peer.recv(f);
    expect(drops).toEqual([["scope", true]]);
    expect(hub.doc.getMap("nav").get("slide")).toBe(1);
    expect(votes()).toEqual({ a: "B" });
    expect(hub.doc.store.pendingStructs).toBeNull();
    // a resync after a reconnect stays refused for the presenter-only part
    const again = hub.join(() => {}, "audience", { owner: "viewer-1" });
    again.recv(Y.encodeStateAsUpdate(viewer));
    expect(hub.doc.getMap("nav").get("slide")).toBe(1);
  });

  test("placeholders are never placed over another peer's clocks", () => {
    const { hub, viewer, frames, votes, vote } = setup();
    vote("a", "A");
    const first = hub.join(() => {}, "audience");
    first.recv(frames[0]!); // `first` brought the viewer's client id in
    // a second connection sends a refused write under that id: the id is not its own, so
    // the write is removed before the check, and no placeholder goes over those clocks
    viewer.getMap("nav").set("slide", 99);
    const drops: boolean[] = [];
    let foreign = 0;
    const other = hub.join(() => {}, "audience", {
      onDrop: (_r, { tombstoned }) => drops.push(tombstoned),
      onForeign: () => foreign++,
    });
    other.recv(frames[1]!);
    expect(foreign).toBe(1);
    // what is left (it deletes the presenter's old value) is refused as out of scope
    expect(drops).toEqual([true]);
    expect(hub.doc.getMap("nav").get("slide")).toBe(1);
    // the relay's clock for that id did not move past what `first` sent
    expect(Y.getState(hub.doc.store, viewer.clientID)).toBe(Y.parseUpdateMeta(frames[0]!).to.get(viewer.clientID)!);
    expect(votes()).toEqual({ a: "A" });
  });

  test("an update that would wait for missing clocks is refused, so nothing is parked unchecked", () => {
    const { hub, peer, viewer, frames, drops } = setup();
    viewer.getMap("nav").set("slide", 50); // refused, not sent yet
    viewer.getMap("nav").set("slide", 60); // would sit behind the gap
    peer.recv(frames[1]!);
    expect(drops).toEqual([["scope", false]]);
    expect(hub.doc.store.pendingStructs).toBeNull();
    peer.recv(frames[0]!);
    expect(drops).toEqual([["scope", false], ["scope", true]]);
    expect(hub.doc.getMap("nav").get("slide")).toBe(1);
    expect(hub.doc.store.pendingStructs).toBeNull();
  });

  test("recv says what became of each update, for the servers' acks", () => {
    let room = true;
    const { peer, frames, vote, viewer } = setup({ capacity: 3, refillPerSec: 0 }, () => room);
    vote("a", "A");
    expect(peer.recv(frames[0]!)).toBe("applied");
    viewer.getMap("nav").set("slide", 9); // presenter-only
    expect(peer.recv(frames[1]!)).toBe("refused");
    room = false;
    vote("b", "B");
    expect(peer.recv(frames[2]!)).toBe("refused"); // the memory stop
    room = true;
    vote("c", "C");
    expect(peer.recv(frames[3]!)).toBe("dropped"); // over the rate: not looked at
    expect(peer.recv(frames[3]!)).toBe("dropped"); // nor anything after, until the resync
    // a trusted peer: applied, and a malformed update is refused rather than thrown
    const hub = new Hub();
    const trusted = hub.join(() => {});
    const ext = new Y.Doc();
    ext.getMap("plugin:poll").set("x", 1);
    expect(trusted.recv(Y.encodeStateAsUpdate(ext))).toBe("applied");
    expect(trusted.recv(new Uint8Array([1, 2, 3, 255, 99, 7]))).toBe("refused");
  });

  test("while the relay has no room, audience writes are refused as `full` and later ones still apply", () => {
    let room = true;
    const { frames, peer, drops, votes, vote } = setup(undefined, () => room);
    vote("a", "A");
    peer.recv(frames[0]!);
    room = false;
    vote("b", "B");
    peer.recv(frames[1]!);
    expect(drops).toEqual([["full", true]]);
    expect(votes()).toEqual({ a: "A" });
    room = true;
    vote("c", "C");
    peer.recv(frames[2]!);
    expect(votes()).toEqual({ a: "A", c: "C" });
  });
});

describe("Hub, a large audience", () => {
  test("a few thousand voters: every vote applies, each within a few ms", () => {
    const scope = { pluginFields: new Map([["poll", new Set(["votes"])]]), wholeRoots: new Set<string>() };
    const hub = new Hub({ audience: { scope } });
    const presenter = new Y.Doc();
    presenter.getMap("plugin:poll").set("question", "Best?");
    presenter.getMap("plugin:poll").set("votes", new Y.Map());
    hub.join(() => {}).recv(Y.encodeStateAsUpdate(presenter));
    const base = Y.encodeStateAsUpdate(hub.doc);
    const voters = 4000;
    // each viewer's first vote, built against the state it joined with
    const frames = Array.from({ length: voters }, (_, i) => {
      const v = new Y.Doc();
      Y.applyUpdate(v, base);
      const sv = Y.encodeStateVector(v);
      (v.getMap("plugin:poll").get("votes") as Y.Map<string>).set(`viewer-${i}`, i % 2 ? "red" : "blue");
      return Y.encodeStateAsUpdate(v, sv);
    });
    // a connection brings in at most 64 client ids: 50 viewers per connection
    const peers = Array.from({ length: voters / 50 }, () => hub.join(() => {}, "audience"));
    const time = (from: number, to: number) => {
      const t = performance.now();
      for (let i = from; i < to; i++) peers[i % peers.length]!.recv(frames[i]!);
      return (performance.now() - t) / (to - from);
    };
    const early = time(0, 200);
    time(200, voters - 200);
    const late = time(voters - 200, voters);
    expect((hub.doc.getMap("plugin:poll").get("votes") as Y.Map<string>).size).toBe(voters);
    console.log(`per vote: ${early.toFixed(3)} ms early, ${late.toFixed(3)} ms at ${voters} voters`);
    // The old whole-doc check cost ~20 ms per vote at 1000 voters and grew with the doc.
    // What is left grows with the number of Yjs clients (one per viewer) inside Yjs
    // itself, a few ms at this size. Loose bound, so a slow CI host does not flake.
    expect(late).toBeLessThan(20);
    hub.destroy();
  }, 60_000);
});

describe("Hub, coalesced broadcasts", () => {
  test("a burst reaches a peer as few merged frames, a lone update at once", async () => {
    const hub = new Hub({ coalesceMs: 30 });
    const got: Uint8Array[] = [];
    hub.join((d) => got.push(d)); // an observer
    const writer = hub.join(() => {});
    const src = new Y.Doc();
    const frames: Uint8Array[] = [];
    src.on("update", (u: Uint8Array) => frames.push(u));
    const before = got.length;
    src.getMap("m").set("first", 0);
    writer.recv(frames[0]!);
    expect(got.length).toBe(before + 1); // the first after a quiet spell: at once
    for (let i = 1; i <= 20; i++) {
      src.getMap("m").set(`k${i}`, i);
      writer.recv(frames[i]!);
    }
    expect(got.length).toBe(before + 1); // the burst waits for the window
    await Bun.sleep(80);
    expect(got.length).toBe(before + 2); // one merged frame
    const mirror = new Y.Doc();
    for (const f of got) Y.applyUpdate(mirror, f);
    expect(Object.keys(mirror.getMap("m").toJSON()).length).toBe(21);
    hub.destroy();
  });

  test("a merged frame from one sender skips that sender, a mixed one goes to all", async () => {
    const hub = new Hub({ coalesceMs: 30 });
    const toA: Uint8Array[] = [];
    const toB: Uint8Array[] = [];
    const a = hub.join((d) => toA.push(d));
    const b = hub.join((d) => toB.push(d));
    const docA = new Y.Doc();
    const docB = new Y.Doc();
    const fa: Uint8Array[] = [];
    const fb: Uint8Array[] = [];
    docA.on("update", (u: Uint8Array) => fa.push(u));
    docB.on("update", (u: Uint8Array) => fb.push(u));
    docA.getMap("m").set("a0", 1);
    a.recv(fa[0]!); // at once, to b only
    docA.getMap("m").set("a1", 1);
    a.recv(fa[1]!);
    docA.getMap("m").set("a2", 1);
    a.recv(fa[2]!);
    await Bun.sleep(80);
    const [aCount, bCount] = [toA.length, toB.length];
    expect(aCount).toBe(1); // only its join state
    expect(bCount).toBe(3); // join state, the first write, the merged pair
    docA.getMap("m").set("a3", 1);
    a.recv(fa[3]!); // quiet again: at once
    docA.getMap("m").set("a4", 1);
    a.recv(fa[4]!);
    docB.getMap("m").set("b0", 1);
    b.recv(fb[0]!);
    await Bun.sleep(80);
    expect(toA.length).toBe(aCount + 1); // the mixed window reaches a too
    hub.destroy();
  });
});


describe("Hub: what a refusal says", () => {
  const scope = { pluginFields: new Map([["poll", new Set(["votes"])]]), wholeRoots: new Set<string>() };

  /** A viewer doc synced from the hub, whose changes go to the hub through `peer`. */
  function viewer(hub: Hub, opts: Parameters<Hub["join"]>[2]) {
    const doc = new Y.Doc();
    const peer = hub.join((d) => Y.applyUpdate(doc, d, "remote"), "audience", opts);
    doc.on("update", (u: Uint8Array, origin: unknown) => origin !== "remote" && peer.recv(u));
    return doc;
  }

  test("names the roots touched, tells a full field from a scope drop, reports accepted writes", () => {
    const hub = new Hub({ audience: { scope: scope as never, caps: { tallyEntries: 1 } } });
    hub.doc.getMap("plugin:poll").set("votes", new Y.Map());
    const drops: Array<{ reason: string; fieldFull?: boolean; roots: string[]; adds: boolean }> = [];
    let accepted = 0;
    const doc = viewer(hub, { onDrop: (reason, info) => drops.push({ reason, ...info }), onAccept: () => accepted++ });
    const votes = () => doc.getMap("plugin:poll").get("votes") as Y.Map<string>;

    votes().set("p1", "A"); // accepted, fills the field
    expect(accepted).toBe(1);
    votes().set("p2", "B"); // a nested map item: the root is found through the doc
    doc.getMap("deck").set("index", 3); // out of scope
    expect(drops.map(({ reason, fieldFull, roots, adds }) => ({ reason, fieldFull, roots, adds }))).toEqual([
      { reason: "scope", fieldFull: true, roots: ["plugin:poll"], adds: true },
      { reason: "scope", fieldFull: false, roots: ["deck"], adds: true },
    ]);
  });

  test("a memory stop drops as `full`; a deletion-only update says it adds nothing", () => {
    // B replaces an accepted entry, so its item names no parent: it is found through A
    let room = true;
    const hub = new Hub({ audience: { scope: scope as never, admit: () => room } });
    hub.doc.getMap("plugin:poll").set("votes", new Y.Map());
    const drops: Array<{ reason: string; roots: string[]; adds: boolean }> = [];
    const doc = viewer(hub, { onDrop: (reason, { roots, adds }) => drops.push({ reason, roots, adds }) });
    const votes = () => doc.getMap("plugin:poll").get("votes") as Y.Map<string>;
    votes().set("p1", "A");
    room = false;
    votes().set("p1", "B"); // replaces an existing entry: found through its left neighbour
    votes().delete("p1");
    expect(drops).toEqual([
      { reason: "full", roots: ["plugin:poll"], adds: true },
      // the deleted entry is the refused one, which the hub only holds as a placeholder
      { reason: "full", roots: [], adds: false },
    ]);
  });
});

describe("Hub: an audience peer writes only on its own Yjs client ids", () => {
  const scope = { pluginFields: new Map([["poll", new Set(["votes"])]]), wholeRoots: new Set<string>() };

  /** An enforced hub with the presenter's poll in it. */
  function setup() {
    const hub = new Hub({ audience: { scope } });
    const presenter = new Y.Doc();
    presenter.getMap("plugin:poll").set("votes", new Y.Map());
    presenter.getMap("nav").set("slide", 1);
    const presenterPeer = hub.join(() => {}, "presenter");
    presenterPeer.recv(Y.encodeStateAsUpdate(presenter));
    const votes = () => (hub.doc.getMap("plugin:poll").get("votes") as Y.Map<string>).toJSON();
    /** A viewer: its own doc and connection, sending each change as it is made. */
    const viewer = (owner?: string, extra: Parameters<Hub["join"]>[2] = {}) => {
      const doc = new Y.Doc();
      Y.applyUpdate(doc, Y.encodeStateAsUpdate(hub.doc));
      let foreign = 0;
      const drops: string[] = [];
      const peer = hub.join(() => {}, "audience", {
        owner,
        onForeign: () => foreign++,
        onDrop: (r) => drops.push(r),
        ...extra,
      });
      const vote = (k: string, v: string) => {
        const sv = Y.encodeStateVector(doc);
        (doc.getMap("plugin:poll").get("votes") as Y.Map<string>).set(k, v);
        peer.recv(Y.encodeStateAsUpdate(doc, sv));
      };
      return { doc, peer, vote, foreign: () => foreign, drops };
    };
    return { hub, presenter, presenterPeer, votes, viewer };
  }

  // The probe from the ticket: placeholders over another viewer's next clocks made the
  // relay skip that viewer's next real write as already known.
  test("placeholders over another viewer's next clocks are removed; that viewer's next vote arrives", () => {
    const { hub, votes, viewer } = setup();
    const a = viewer("p:a");
    a.vote("a", "A");
    const b = viewer("p:b");
    const next = Y.getState(hub.doc.store, a.doc.clientID);
    b.peer.recv(tombstoneUpdate([{ client: a.doc.clientID, clock: next, length: 50 }]));
    expect(b.foreign()).toBe(1);
    expect(Y.getState(hub.doc.store, a.doc.clientID)).toBe(next);
    a.vote("a", "B");
    expect(votes()).toEqual({ a: "B" });
    expect(a.drops).toEqual([]);
  });

  test("content under another viewer's or the presenter's id is removed; their own writes still arrive", () => {
    const { hub, presenter, presenterPeer, votes, viewer } = setup();
    const a = viewer("p:a");
    a.vote("a", "A");
    // b copies a's doc and writes as a's client id, then as the presenter's
    const b = viewer("p:b");
    for (const victim of [a.doc.clientID, presenter.clientID]) {
      const forged = new Y.Doc();
      Y.applyUpdate(forged, Y.encodeStateAsUpdate(hub.doc));
      forged.clientID = victim;
      const sv = Y.encodeStateVector(forged);
      (forged.getMap("plugin:poll").get("votes") as Y.Map<string>).set("b", "forged");
      b.peer.recv(Y.encodeStateAsUpdate(forged, sv));
    }
    expect(b.foreign()).toBe(2);
    expect(votes()).toEqual({ a: "A" });
    a.vote("a", "B");
    const sv = Y.encodeStateVector(presenter);
    presenter.getMap("nav").set("slide", 2);
    presenterPeer.recv(Y.encodeStateAsUpdate(presenter, sv));
    expect(votes()).toEqual({ a: "B" });
    expect(hub.doc.getMap("nav").get("slide")).toBe(2);
  });

  test("the same client reconnecting (same owner) continues its old id; its resync delivers what the relay missed", () => {
    const { votes, viewer } = setup();
    const a = viewer("r:token-a");
    a.vote("a", "A");
    // a vote made while the connection was dying: the relay never got it
    (a.doc.getMap("plugin:poll").get("votes") as Y.Map<string>).set("a", "B");
    a.peer.leave();
    const again = viewer("r:token-a");
    again.peer.recv(Y.encodeStateAsUpdate(a.doc)); // the resync
    expect(votes()).toEqual({ a: "B" });
    expect(again.foreign()).toBe(0);
    expect(again.drops).toEqual([]);
    // and it keeps working, with no refusal loop
    const sv = Y.encodeStateVector(a.doc);
    (a.doc.getMap("plugin:poll").get("votes") as Y.Map<string>).set("a", "C");
    again.peer.recv(Y.encodeStateAsUpdate(a.doc, sv));
    expect(votes()).toEqual({ a: "C" });
    expect(again.drops).toEqual([]);
  });

  test("an old client (keeps its id, known by its participant) keeps working across reconnects", () => {
    const { votes, viewer } = setup();
    const a = viewer("p:old", { claimSeeded: true });
    a.vote("a", "A");
    a.peer.leave();
    const again = viewer("p:old", { claimSeeded: true });
    again.doc.clientID = a.doc.clientID;
    Y.applyUpdate(again.doc, Y.encodeStateAsUpdate(a.doc));
    again.peer.recv(Y.encodeStateAsUpdate(again.doc));
    again.vote("a", "B");
    expect(votes()).toEqual({ a: "B" });
    expect(again.foreign()).toBe(0);
    expect(again.drops).toEqual([]);
  });

  test("a resync that carries another client's writes the relay lacks keeps its own part", () => {
    const { votes, viewer } = setup();
    const c = viewer("r:c");
    c.vote("c", "C1");
    // c's next vote reached b, but not the relay (lost in a crash, say)
    const sv = Y.encodeStateVector(c.doc);
    (c.doc.getMap("plugin:poll").get("votes") as Y.Map<string>).set("c", "C2");
    const lost = Y.encodeStateAsUpdate(c.doc, sv);
    const b = viewer("r:b");
    Y.applyUpdate(b.doc, lost);
    (b.doc.getMap("plugin:poll").get("votes") as Y.Map<string>).set("b", "B");
    b.peer.recv(Y.encodeStateAsUpdate(b.doc)); // b's resync
    expect(b.foreign()).toBe(1); // c's part removed, without a refusal
    expect(b.drops).toEqual([]);
    // (the deletion of c's earlier vote that came with it is kept: a delete set does not
    // say whose update made it, and c's own resync brings the rest)
    expect(votes().b).toBe("B");
    // c's own resync delivers it
    c.peer.recv(Y.encodeStateAsUpdate(c.doc));
    expect(votes()).toEqual({ c: "C2", b: "B" });
  });

  test("after a reseed an old client may continue its id, but no one may take the presenter's", () => {
    const { hub, presenter, votes, viewer } = setup();
    const old = viewer("p:old", { claimSeeded: true });
    old.vote("o", "A");
    // the relay restarts: a new hub seeded from the stored state, owners forgotten
    const next = new Hub({ audience: { scope } });
    next.seed(hub.snapshot());
    const join = (owner: string, claimSeeded: boolean) => {
      let foreign = 0;
      const peer = next.join(() => {}, "audience", { owner, claimSeeded, onForeign: () => foreign++ });
      return { peer, foreign: () => foreign };
    };
    // an attacker (claiming to be an old client) tries the presenter's next clocks
    const mallory = join("p:mallory", true);
    mallory.peer.recv(tombstoneUpdate([{ client: presenter.clientID, clock: Y.getState(next.doc.store, presenter.clientID), length: 9 }]));
    expect(mallory.foreign()).toBe(1);
    // a current client (resume token, never claims seeded ids) cannot take the old one's id
    const current = join("r:x", false);
    current.peer.recv(tombstoneUpdate([{ client: old.doc.clientID, clock: Y.getState(next.doc.store, old.doc.clientID), length: 9 }]));
    expect(current.foreign()).toBe(1);
    // the old client reconnects and votes again under its id
    const back = join("p:old", true);
    const sv = Y.encodeStateVector(old.doc);
    (old.doc.getMap("plugin:poll").get("votes") as Y.Map<string>).set("o", "B");
    back.peer.recv(Y.encodeStateAsUpdate(old.doc, sv));
    expect(back.foreign()).toBe(0);
    expect((next.doc.getMap("plugin:poll").get("votes") as Y.Map<string>).toJSON()).toEqual({ o: "B" });
    expect(votes()).toEqual({ o: "A" });
    next.destroy();
  });

  test("a resync that carries the delete of an item the relay never got is not refused; only that delete goes", () => {
    const { hub, votes, viewer } = setup();
    const g = viewer("r:g");
    g.vote("g", "1");
    // g changes its vote twice; both changes reach b but not the relay (lost in a move)
    const sv = Y.encodeStateVector(g.doc);
    (g.doc.getMap("plugin:poll").get("votes") as Y.Map<string>).set("g", "2");
    (g.doc.getMap("plugin:poll").get("votes") as Y.Map<string>).set("g", "3");
    const lost = Y.encodeStateAsUpdate(g.doc, sv);
    const b = viewer("r:b");
    Y.applyUpdate(b.doc, lost);
    (b.doc.getMap("plugin:poll").get("votes") as Y.Map<string>).set("b", "B");
    b.peer.recv(Y.encodeStateAsUpdate(b.doc)); // b's resync deletes g's "2", which the relay lacks
    expect(b.drops).toEqual([]);
    // the delete of g's "1", which the relay has, comes along: a delete set does not say whose it is
    expect(votes()).toEqual({ b: "B" });
    // g's own resync brings the rest
    g.peer.recv(Y.encodeStateAsUpdate(g.doc));
    expect(votes()).toEqual({ g: "3", b: "B" });
    expect(hub.doc.store.pendingDs).toBeNull();
  });

  test("a delete aimed at clocks the presenter has not written yet is dropped, never kept for later", () => {
    const { hub, presenter, presenterPeer, viewer } = setup();
    const m = viewer("r:m");
    const ds = Y.createDeleteSet();
    ds.clients.set(presenter.clientID, [{ clock: Y.getState(presenter.store, presenter.clientID), len: 5 } as never]);
    const bytes = Y.encodeSnapshot(Y.createSnapshot(ds, new Map()));
    // an update with no structs: zero clients, then the delete set
    const forged = new Uint8Array([0, ...bytes.subarray(0, bytes.length - 1)]);
    m.peer.recv(forged);
    expect(hub.doc.store.pendingDs).toBeNull();
    const sv = Y.encodeStateVector(presenter);
    presenter.getMap("nav").set("slide", 2);
    presenterPeer.recv(Y.encodeStateAsUpdate(presenter, sv));
    expect(hub.doc.getMap("nav").get("slide")).toBe(2);
  });

  test("a delete of something the audience may not delete is still refused", () => {
    const { hub, presenter, viewer } = setup();
    const m = viewer("r:m");
    const d = new Y.Doc();
    Y.applyUpdate(d, Y.encodeStateAsUpdate(hub.doc));
    const sv = Y.encodeStateVector(d);
    d.getMap("nav").delete("slide");
    m.peer.recv(Y.encodeStateAsUpdate(d, sv));
    expect(m.drops).toEqual(["scope"]);
    expect(hub.doc.getMap("nav").get("slide")).toBe(1);
    expect(presenter.getMap("nav").get("slide")).toBe(1);
  });

  test("withoutUnknownDeletes leaves an update the doc can take byte for byte as it is", () => {
    const { hub } = setup();
    const d = new Y.Doc();
    const votes = new Y.Map<string>();
    d.getMap("plugin:poll").set("votes", votes);
    for (let i = 0; i < 50; i++) votes.set(`k${i % 7}`, `v${i}`);
    for (let i = 0; i < 3; i++) votes.delete(`k${i}`);
    const full = Y.encodeStateAsUpdate(d);
    const doc = new Y.Doc();
    Y.applyUpdate(doc, full);
    expect(withoutUnknownDeletes(full, doc)).toBe(full);
    // against a doc that lacks everything the deletes are all on the update's own items
    expect(withoutUnknownDeletes(full, new Y.Doc())).toBe(full);
    // the update without its first 20 clocks, to a doc that has none of them: the deletes
    // of those clocks go, every struct stays
    const later = Y.diffUpdate(full, encodeSv(new Map([[d.clientID, 20]])));
    const pruned = withoutUnknownDeletes(later, new Y.Doc())!;
    expect(pruned).not.toBeNull();
    expect(pruned.length).toBeLessThan(later.length);
    expect(Y.decodeUpdate(pruned).structs.length).toBe(Y.decodeUpdate(later).structs.length);
    hub.destroy();
  });

  test("after a reseed with the stored owners, a returning client continues its own id and no one else may", () => {
    const owners: Array<[number, string]> = [];
    const hub = new Hub({ audience: { scope }, onOwner: (client, owner) => owners.push([client, owner]) });
    const presenter = new Y.Doc();
    presenter.getMap("plugin:poll").set("votes", new Y.Map<string>());
    presenter.getMap("nav").set("slide", 1);
    hub.join(() => {}, "presenter").recv(Y.encodeStateAsUpdate(presenter));
    const doc = new Y.Doc();
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(hub.doc));
    const a = hub.join(() => {}, "audience", { owner: "r:a" });
    let sv = Y.encodeStateVector(doc);
    (doc.getMap("plugin:poll").get("votes") as Y.Map<string>).set("a", "A");
    a.recv(Y.encodeStateAsUpdate(doc, sv));
    expect(owners).toEqual([[doc.clientID, "r:a"]]);
    expect(hub.ownerEntries()).toEqual([[doc.clientID, "r:a"]]);
    // a vote the relay took but did not store, then the move
    const stored = hub.snapshot();
    sv = Y.encodeStateVector(doc);
    (doc.getMap("plugin:poll").get("votes") as Y.Map<string>).set("a", "B");
    a.recv(Y.encodeStateAsUpdate(doc, sv));

    const next = new Hub({ audience: { scope } });
    next.seed(stored);
    // a stored owner can never take the presenter's id
    next.adopt([...owners, [presenter.clientID, "r:mallory"]]);
    let foreign = 0;
    const mallory = next.join(() => {}, "audience", { owner: "r:mallory", onForeign: () => foreign++ });
    mallory.recv(tombstoneUpdate([{ client: doc.clientID, clock: Y.getState(next.doc.store, doc.clientID), length: 9 }]));
    mallory.recv(tombstoneUpdate([{ client: presenter.clientID, clock: Y.getState(next.doc.store, presenter.clientID), length: 9 }]));
    expect(foreign).toBe(2);
    // the viewer comes back under a fresh id; its resync carries the lost vote on the old one
    doc.clientID = 4242;
    const back = next.join(() => {}, "audience", { owner: "r:a", onForeign: () => foreign++ });
    back.recv(Y.encodeStateAsUpdate(doc));
    expect(foreign).toBe(2);
    expect((next.doc.getMap("plugin:poll").get("votes") as Y.Map<string>).toJSON()).toEqual({ a: "B" });
    hub.destroy();
    next.destroy();
  });
});

/** A state vector for `Y.diffUpdate`. */
function encodeSv(sv: Map<number, number>): Uint8Array {
  const out: number[] = [];
  const varUint = (n: number) => {
    while (n > 0x7f) {
      out.push(0x80 | (n & 0x7f));
      n = Math.floor(n / 128);
    }
    out.push(n);
  };
  varUint(sv.size);
  for (const [client, clock] of sv) {
    varUint(client);
    varUint(clock);
  }
  return new Uint8Array(out);
}
