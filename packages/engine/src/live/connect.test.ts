import { afterEach, beforeEach, describe, expect, jest, test } from "bun:test";
import * as Y from "yjs";
import { connectLive } from "./connect";
import { LIVE_CLOSE, LIVE_PROTOCOL, parseNotice, type LiveState } from "./protocol";

// Minimal WebSocket stand-in so we can unit-test connect without a server.
class MockWS {
  CONNECTING = 0;
  OPEN = 1;
  /** A hung server: closing never completes, so no close event. */
  hung = false;
  readyState = 0;
  binaryType = "blob";
  sent: Uint8Array[] = [];
  private listeners: Record<string, Array<(e?: unknown) => void>> = {};
  constructor(public url: string) {}
  addEventListener(type: string, cb: (e?: unknown) => void) {
    (this.listeners[type] ??= []).push(cb);
  }
  send(d: Uint8Array) {
    this.sent.push(d);
  }
  close() {
    if (this.hung) {
      this.readyState = 2; // CLOSING, forever
      return;
    }
    this.readyState = 3;
    this.emit("close");
  }
  /** The server closes the socket with a code. */
  serverClose(code: number, reason = "") {
    this.readyState = 3;
    this.emit("close", { code, reason });
  }
  // test drivers
  open() {
    this.readyState = 1;
    this.emit("open");
  }
  deliver(bytes: Uint8Array) {
    const copy = new Uint8Array(bytes);
    this.emit("message", { data: copy.buffer });
  }
  deliverText(text: string) {
    this.emit("message", { data: text });
  }
  private emit(type: string, e?: unknown) {
    (this.listeners[type] ?? []).forEach((cb) => cb(e));
  }
}

const info = { ws: "ws://h/sync?t=tok", session: "s", role: "viewer" as const, token: "tok" };

// Every test runs on fake timers: reconnect delays, backoffs and the watchdog are
// counted in fake milliseconds, so a busy host (a CI build next door) cannot make a
// timer fire late and change what a test sees. Date.now moves with the fake clock,
// and microtasks (a refused socket closing) run between the timers that fire.
beforeEach(() => {
  jest.useFakeTimers();
});
afterEach(() => {
  jest.useRealTimers();
});

/** Let `ms` fake milliseconds pass. Pending microtasks run first, as they would before
 *  any real timer, and the promises the timers settled run after. */
async function advance(ms: number): Promise<void> {
  await flush();
  jest.advanceTimersByTime(ms);
  await flush();
}

async function flush(): Promise<void> {
  for (let i = 0; i < 10; i++) await Promise.resolve();
}

describe("connectLive (mock WS)", () => {
  test("pushes state on open, applies incoming, forwards local updates", () => {
    const created: MockWS[] = [];
    const WS = function (url: string) {
      const s = new MockWS(url);
      created.push(s);
      return s;
    } as unknown as typeof WebSocket;

    let connected = false;
    const conn = connectLive(info, "p9", { WS, staleMs: 0 });
    conn.onStatus((c) => (connected = c));
    const sock = created[0]!;

    expect(sock.url).toContain("p=p9"); // participant appended
    sock.open();
    expect(connected).toBe(true);
    expect(sock.sent.length).toBe(1); // initial state push

    const ext = new Y.Doc();
    ext.getMap("plugin:poll").set("k", 5);
    const before = sock.sent.length;
    sock.deliver(Y.encodeStateAsUpdate(ext));
    expect(conn.doc.getMap("plugin:poll").get("k")).toBe(5);
    expect(sock.sent.length).toBe(before); // remote-origin → no echo

    conn.doc.getMap("plugin:poll").set("z", 9);
    expect(sock.sent.length).toBe(before + 1); // local change forwarded

    conn.close();
  });

  test("ignores a malformed incoming frame without throwing", () => {
    const created: MockWS[] = [];
    const WS = function (url: string) {
      const s = new MockWS(url);
      created.push(s);
      return s;
    } as unknown as typeof WebSocket;
    const conn = connectLive(info, "p", { WS, staleMs: 0 });
    created[0]!.open();
    expect(() => created[0]!.deliver(new Uint8Array([1, 2, 3, 255, 99]))).not.toThrow();
    conn.close();
  });

  test("auto-reconnects after a close, and stop() halts reconnection", async () => {
    const created: MockWS[] = [];
    const WS = function (url: string) {
      const s = new MockWS(url);
      created.push(s);
      return s;
    } as unknown as typeof WebSocket;

    const conn = connectLive(info, "p", { WS, reconnectBaseMs: 10, reconnectMaxMs: 20, staleMs: 0 });
    created[0]!.open();
    expect(created.length).toBe(1);

    created[0]!.close(); // network blip
    await advance(40);
    expect(created.length).toBeGreaterThanOrEqual(2); // reconnected with a fresh socket

    const countAfterClose = created.length;
    conn.close(); // explicit close
    created[countAfterClose - 1]!.close();
    await advance(40);
    expect(created.length).toBe(countAfterClose); // no further reconnect attempts
  });

  test("watchdog force-reconnects a half-open socket (no frames within staleMs)", async () => {
    const created: MockWS[] = [];
    const WS = function (url: string) {
      const s = new MockWS(url);
      created.push(s);
      return s;
    } as unknown as typeof WebSocket;

    const conn = connectLive(info, "p", { WS, reconnectBaseMs: 10, reconnectMaxMs: 20, staleMs: 60 });
    created[0]!.open(); // connected, but no frames ever arrive (half-open)
    await advance(180);
    expect(created.length).toBeGreaterThanOrEqual(2); // watchdog closed the stale socket → reconnect
    conn.close();
  });
});

describe("connectLive recovery escalation", () => {
  test("fires onUnrecoverable once after N consecutive failed reconnects", async () => {
    const created: MockWS[] = [];
    const WS = function (url: string) {
      const s = new MockWS(url);
      created.push(s);
      queueMicrotask(() => s.close()); // simulate connection refused (session gone)
      return s;
    } as unknown as typeof WebSocket;

    let recovered = 0;
    const conn = connectLive(info, "p", {
      WS,
      staleMs: 0,
      reconnectBaseMs: 1,
      reconnectMaxMs: 1,
      reloadAfterAttempts: 3,
      onUnrecoverable: () => recovered++,
    });

    await advance(80);
    expect(recovered).toBe(1); // escalated exactly once
    expect(created.length).toBeGreaterThanOrEqual(3); // retried, then gave up
    conn.close();
  });

  test("a successful open resets the attempt counter (no false escalation)", async () => {
    const created: MockWS[] = [];
    const WS = function (url: string) {
      const s = new MockWS(url);
      created.push(s);
      return s;
    } as unknown as typeof WebSocket;
    let recovered = 0;
    const conn = connectLive(info, "p", {
      WS,
      staleMs: 0,
      reconnectBaseMs: 1,
      reloadAfterAttempts: 2,
      onUnrecoverable: () => recovered++,
    });
    created[0]!.open(); // immediate success resets attempt to 0
    await advance(30);
    expect(recovered).toBe(0);
    conn.close();
  });
});

describe("connectLive close codes and protocol version", () => {
  const factory = () => {
    const created: MockWS[] = [];
    const WS = function (url: string) {
      const s = new MockWS(url);
      created.push(s);
      return s;
    } as unknown as typeof WebSocket;
    return { created, WS };
  };

  test("sends its protocol version", () => {
    const { created, WS } = factory();
    const conn = connectLive(info, "p", { WS, staleMs: 0 });
    expect(new URL(created[0]!.url).searchParams.get("v")).toBe(String(LIVE_PROTOCOL));
    conn.close();
  });

  for (const code of [LIVE_CLOSE.RESTARTING, LIVE_CLOSE.MOVED, LIVE_CLOSE.GRANT_EXPIRED]) {
    test(`reconnects at once after close ${code}, even after failures`, async () => {
      const { created, WS } = factory();
      // A long backoff: only an immediate reconnect makes it within the test.
      const conn = connectLive(info, "p", { WS, staleMs: 0, reconnectBaseMs: 5000, reconnectMaxMs: 5000 });
      const states: string[] = [];
      conn.onState((s) => states.push(s.status));
      created[0]!.open();
      created[0]!.serverClose(code);
      await advance(400);
      expect(created.length).toBe(2);
      created[1]!.open();
      expect(states).toEqual(["connecting", "connected", "reconnecting", "connected"]);
      conn.close();
    });
  }

  test("after a planned close, failed reconnects retry quickly instead of backing off", async () => {
    const created: MockWS[] = [];
    let refuse = false;
    const WS = function (url: string) {
      const s = new MockWS(url);
      created.push(s);
      if (refuse) queueMicrotask(() => s.close()); // the talk is not placed again yet
      return s;
    } as unknown as typeof WebSocket;
    const conn = connectLive(info, "p", { WS, staleMs: 0, reconnectBaseMs: 5000, reconnectMaxMs: 5000, quickRetryMs: 20 });
    created[0]!.open();
    refuse = true;
    created[0]!.serverClose(LIVE_CLOSE.RESTARTING);
    await advance(400);
    // With a 5 s backoff there would be one attempt; quick retries make several.
    expect(created.length).toBeGreaterThan(5);
    refuse = false;
    await advance(100);
    created.at(-1)!.open();
    // Back to normal: a plain drop now backs off again.
    const before = created.length;
    created.at(-1)!.serverClose(1006);
    await advance(300);
    expect(created.length).toBe(before);
    conn.close();
  });

  test("the quick retries end after their window", async () => {
    const created: MockWS[] = [];
    const WS = function (url: string) {
      const s = new MockWS(url);
      created.push(s);
      if (created.length > 1) queueMicrotask(() => s.close());
      return s;
    } as unknown as typeof WebSocket;
    const conn = connectLive(info, "p", { WS, staleMs: 0, reconnectBaseMs: 5000, reconnectMaxMs: 5000, quickRetryMs: 10, quickRetryWindowMs: 150 });
    created[0]!.open();
    created[0]!.serverClose(LIVE_CLOSE.MOVED);
    await advance(400);
    const settled = created.length;
    await advance(300);
    expect(created.length).toBe(settled); // backing off now
    conn.close();
  });

  test("a dropped update: reconnects at once and resends the whole state, without a hint", async () => {
    const { created, WS } = factory();
    const conn = connectLive(info, "p", { WS, staleMs: 0, reconnectBaseMs: 5000, reconnectMaxMs: 5000 });
    const states: LiveState[] = [];
    conn.onState((s) => states.push(s));
    created[0]!.open();
    conn.doc.getMap("plugin:reactions").set("r1", "x");
    created[0]!.serverClose(LIVE_CLOSE.DROPPED, "rate");
    await advance(400);
    expect(created.length).toBe(2);
    created[1]!.open();
    const resent = new Y.Doc();
    Y.applyUpdate(resent, created[1]!.sent[0]!);
    expect(resent.getMap("plugin:reactions").get("r1")).toBe("x");
    expect(states.some((st) => st.sending)).toBe(false);
    conn.close();
  });

  test("dropped again within the window: shows the sending hint and backs off instead of looping", async () => {
    const { created, WS } = factory();
    const conn = connectLive(info, "p", {
      WS,
      staleMs: 0,
      reconnectBaseMs: 150,
      reconnectMaxMs: 5000,
      dropWindowMs: 10_000,
      sendingHintMs: 100,
    });
    const states: LiveState[] = [];
    conn.onState((s) => states.push(s));
    created[0]!.open();
    created[0]!.serverClose(LIVE_CLOSE.DROPPED, "rate");
    await advance(300);
    created[1]!.open();
    created[1]!.serverClose(LIVE_CLOSE.DROPPED, "rate");
    expect(states.at(-1)).toEqual({ status: "reconnecting", sending: true });
    await advance(50);
    expect(created.length).toBe(2); // not at once
    await advance(250);
    expect(created.length).toBe(3); // after the backoff
    created[2]!.open();
    expect(states.at(-1)).toEqual({ status: "connected", sending: true });
    // a third drop in a row waits twice as long
    created[2]!.serverClose(LIVE_CLOSE.DROPPED, "rate");
    await advance(200);
    expect(created.length).toBe(3);
    await advance(250);
    expect(created.length).toBe(4);
    created[3]!.open();
    await advance(150);
    expect(states.at(-1)).toEqual({ status: "connected", sending: undefined });
    conn.close();
  });

  test("a viewer uses a fresh client id on each connection; a presenter keeps its id", async () => {
    for (const role of ["viewer", "presenter"] as const) {
      const { created, WS } = factory();
      const conn = connectLive({ ...info, role }, "p", { WS, staleMs: 0 });
      created[0]!.open();
      const first = conn.doc.clientID;
      created[0]!.serverClose(LIVE_CLOSE.RESTARTING);
      if (role === "viewer") expect(conn.doc.clientID).not.toBe(first);
      else expect(conn.doc.clientID).toBe(first);
      conn.close();
    }
  });

  test("a plain drop backs off", async () => {
    const { created, WS } = factory();
    const conn = connectLive(info, "p", { WS, staleMs: 0, reconnectBaseMs: 5000, reconnectMaxMs: 5000 });
    created[0]!.open();
    created[0]!.serverClose(1006);
    await advance(400);
    expect(created.length).toBe(1);
    conn.close();
  });

  test("ended: stops for good and keeps the doc readable", async () => {
    const { created, WS } = factory();
    const conn = connectLive(info, "p", { WS, staleMs: 0, reconnectBaseMs: 1, reconnectMaxMs: 1 });
    let state: LiveState | undefined;
    conn.onState((s) => (state = s));
    created[0]!.open();
    conn.doc.getMap("m").set("votes", 3);
    created[0]!.serverClose(LIVE_CLOSE.ENDED, "ended");
    await advance(50);
    expect(created.length).toBe(1);
    expect(state?.status).toBe("ended");
    expect(conn.doc.getMap("m").get("votes")).toBe(3);
    conn.close();
  });

  test("full: stops at once and does not knock again, even when the network comes back", async () => {
    const { created, WS } = factory();
    const conn = connectLive(info, "p", { WS, staleMs: 0, reconnectBaseMs: 1, reconnectMaxMs: 1 });
    let state: LiveState | undefined;
    conn.onState((s) => (state = s));
    created[0]!.open();
    created[0]!.serverClose(LIVE_CLOSE.FULL, "full");
    await advance(50);
    globalThis.dispatchEvent?.(new Event("online"));
    await advance(50);
    expect(created.length).toBe(1);
    expect(state?.status).toBe("full");
    conn.close();
  });

  test("full before the socket ever opened (the relay closes right after the upgrade)", async () => {
    const { created, WS } = factory();
    const conn = connectLive(info, "p", { WS, staleMs: 0, reconnectBaseMs: 1, reconnectMaxMs: 1 });
    let state: LiveState | undefined;
    conn.onState((s) => (state = s));
    created[0]!.serverClose(LIVE_CLOSE.FULL, "full");
    await advance(50);
    expect(created.length).toBe(1);
    expect(state?.status).toBe("full");
    expect(conn.synced).toBe(false);
    conn.close();
  });

  test("too old: stops and passes on the server's message", async () => {
    const { created, WS } = factory();
    const conn = connectLive(info, "p", { WS, staleMs: 0, reconnectBaseMs: 1, reconnectMaxMs: 1 });
    let state: LiveState | undefined;
    conn.onState((s) => (state = s));
    created[0]!.serverClose(LIVE_CLOSE.PROTOCOL_TOO_OLD, "update please");
    await advance(50);
    expect(created.length).toBe(1);
    expect(state).toEqual({ status: "outdated", message: "update please" });
    conn.close();
  });
});

describe("connectLive and a hung server", () => {
  const factory = () => {
    const created: MockWS[] = [];
    const WS = function (url: string) {
      const s = new MockWS(url);
      created.push(s);
      return s;
    } as unknown as typeof WebSocket;
    return { created, WS };
  };

  test("a silent open socket is given up without waiting for its close event", async () => {
    const { created, WS } = factory();
    const conn = connectLive(info, "p", { WS, staleMs: 60, reconnectBaseMs: 10, reconnectMaxMs: 10 });
    created[0]!.open();
    created[0]!.hung = true; // the server froze: no frames, and closing never completes
    await advance(250);
    expect(created.length).toBeGreaterThanOrEqual(2);
    conn.close();
  });

  test("a connection attempt that never opens is retried", async () => {
    const { created, WS } = factory();
    const conn = connectLive(info, "p", { WS, staleMs: 60_000, connectTimeoutMs: 60, reconnectBaseMs: 10, reconnectMaxMs: 10 });
    created[0]!.hung = true; // never opens
    await advance(250);
    expect(created.length).toBeGreaterThanOrEqual(2);
    conn.close();
  });
});

describe("connectLive: refused writes (protocol 2 notices)", () => {
  const setup = (opts: Parameters<typeof connectLive>[2] = {}) => {
    const created: MockWS[] = [];
    const WS = function (url: string) {
      const s = new MockWS(url);
      created.push(s);
      return s;
    } as unknown as typeof WebSocket;
    const conn = connectLive(info, "p1", { WS, staleMs: 0, ...opts });
    created[0]!.open();
    return { conn, created, sock: () => created[created.length - 1]! };
  };

  test("asks for protocol 4", () => {
    const { sock } = setup();
    expect(LIVE_PROTOCOL).toBe(4);
    expect(sock().url).toContain("v=4");
  });

  test("`refused` then `reset` + state: the doc is replaced by the server's, the viewer is told, no reconnect", () => {
    const { conn, created, sock } = setup();
    const server = new Y.Doc();
    server.getMap("plugin:poll").set("votes", new Y.Map());
    sock().deliver(Y.encodeStateAsUpdate(server));
    const old = conn.doc;
    (old.getMap("plugin:poll").get("votes") as Y.Map<string>).set("p1", "A"); // refused by the server
    const sentBefore = sock().sent.length;

    const docs: Y.Doc[] = [];
    conn.onDoc((d) => docs.push(d));
    let refusals = new Map() as ReadonlyMap<string, { reason: string }>;
    conn.onRefusals((r) => (refusals = r));

    sock().deliverText(JSON.stringify({ t: "refused", reason: "full", roots: ["plugin:poll"] }));
    expect(refusals.get("plugin:poll")?.reason).toBe("full");
    sock().deliverText(JSON.stringify({ t: "reset" }));
    sock().deliver(Y.encodeStateAsUpdate(server));

    expect(docs.length).toBe(1);
    expect(conn.doc).toBe(docs[0]!);
    expect(conn.doc).not.toBe(old);
    expect(conn.doc.clientID).not.toBe(old.clientID);
    expect((conn.doc.getMap("plugin:poll").get("votes") as Y.Map<string>).toJSON()).toEqual({}); // vote not cast
    expect(created.length).toBe(1); // no reconnect
    expect(sock().sent.length).toBe(sentBefore); // replacing the doc sends nothing

    // later writes go out from the new doc, and clear the message for that root
    (conn.doc.getMap("plugin:poll").get("votes") as Y.Map<string>).set("p1", "B");
    expect(sock().sent.length).toBe(sentBefore + 1);
    expect(refusals.has("plugin:poll")).toBe(false);
    // the old doc is detached: a stale write there goes nowhere
    old.getMap("plugin:poll").set("stale", 1);
    expect(sock().sent.length).toBe(sentBefore + 1);
  });

  test("`refusing` sets the presenter state; it is cleared when the connection drops", () => {
    const { conn, sock } = setup();
    let state: LiveState = { status: "connecting" };
    conn.onState((s) => (state = s));
    sock().deliverText(JSON.stringify({ t: "refusing", reason: "busy" }));
    expect(state.refusing).toBe("busy");
    sock().deliverText(JSON.stringify({ t: "refusing", reason: null }));
    expect(state.refusing).toBeUndefined();
    sock().deliverText(JSON.stringify({ t: "refusing", reason: "full" }));
    sock().serverClose(1006);
    expect(state.refusing).toBeUndefined();
    conn.close();
  });

  test("unknown or malformed text frames are ignored", () => {
    const { conn, sock } = setup();
    const docs: Y.Doc[] = [];
    conn.onDoc((d) => docs.push(d));
    let refusals = new Map() as ReadonlyMap<string, unknown>;
    conn.onRefusals((r) => (refusals = r));
    for (const t of ["not json", "42", "null", '{"t":"refused","reason":"nope"}', '{"t":"future"}']) sock().deliverText(t);
    sock().deliver(Y.encodeStateAsUpdate(new Y.Doc()));
    expect(docs.length).toBe(0);
    expect(refusals.size).toBe(0);
  });

  test("after many doc replacements on one connection it reconnects (the server caps client ids per connection)", async () => {
    const { conn, created, sock } = setup({ maxResetsPerConnection: 3, reconnectBaseMs: 5 });
    const state = Y.encodeStateAsUpdate(new Y.Doc());
    for (let i = 0; i < 2; i++) {
      sock().deliverText(JSON.stringify({ t: "reset" }));
      sock().deliver(state);
    }
    await advance(40);
    expect(created.length).toBe(1);
    sock().deliverText(JSON.stringify({ t: "reset" }));
    sock().deliver(state);
    await advance(40);
    expect(created.length).toBe(2);
    conn.close();
  });
});

describe("connectLive: session state and resume token", () => {
  const setup = () => {
    const created: MockWS[] = [];
    const WS = function (url: string) {
      const s = new MockWS(url);
      created.push(s);
      return s;
    } as unknown as typeof WebSocket;
    const conn = connectLive(info, "p1", { WS, staleMs: 0, reconnectBaseMs: 5 });
    created[0]!.open();
    return { conn, created, sock: () => created[created.length - 1]! };
  };

  test("synced once the first state frame is applied, not on a text frame, and it stays so over reconnects", async () => {
    const { conn, created, sock } = setup();
    let calls = 0;
    conn.onSynced(() => calls++);
    expect(conn.synced).toBe(false);
    sock().deliverText(JSON.stringify({ t: "resume", token: "ab".repeat(16) }));
    expect(conn.synced).toBe(false);
    sock().deliver(Y.encodeStateAsUpdate(new Y.Doc()));
    expect(conn.synced).toBe(true);
    expect(calls).toBe(1);
    sock().serverClose(1006);
    await advance(30);
    expect(created.length).toBe(2);
    expect(conn.synced).toBe(true);
    let late = 0;
    conn.onSynced(() => late++); // already synced: at once
    expect(late).toBe(1);
    conn.close();
  });

  test("sends the resume token back when it reconnects; ignores a malformed one", async () => {
    const { conn, created, sock } = setup();
    expect(sock().url).not.toContain("r=");
    sock().deliverText(JSON.stringify({ t: "resume", token: "not a token!" }));
    sock().serverClose(1006);
    await advance(30);
    expect(created[1]!.url).not.toContain("r=");
    const given = "c".repeat(32); // a well-formed token (hex, 32 chars)
    created[1]!.open();
    created[1]!.deliverText(JSON.stringify({ t: "resume", token: given }));
    created[1]!.serverClose(1006);
    await advance(30);
    expect(created[2]!.url).toContain(`r=${given}`);
    conn.close();
  });
});

describe("connectLive: backoff spread and the network coming back", () => {
  const factory = () => {
    const created: MockWS[] = [];
    const WS = function (url: string) {
      const s = new MockWS(url);
      created.push(s);
      return s;
    } as unknown as typeof WebSocket;
    return { created, WS };
  };

  /** The delays connectLive asks setTimeout for while `run` runs, with Math.random fixed. */
  function delaysWith(random: number, run: () => void): number[] {
    const delays: number[] = [];
    const realTimeout = globalThis.setTimeout;
    const realRandom = Math.random;
    globalThis.setTimeout = ((fn: () => void, ms?: number) => {
      delays.push(ms ?? 0);
      return realTimeout(() => {}, 0);
    }) as typeof setTimeout;
    Math.random = () => random;
    try {
      run();
    } finally {
      globalThis.setTimeout = realTimeout;
      Math.random = realRandom;
    }
    return delays;
  }

  test("a plain drop waits a random share longer, so an audience does not come back in lockstep", () => {
    const { created, WS } = factory();
    let conn: ReturnType<typeof connectLive> | undefined;
    const low = delaysWith(0, () => {
      conn = connectLive(info, "p", { WS, staleMs: 0, reconnectBaseMs: 1000, reconnectMaxMs: 8000 });
      created[0]!.open();
      created[0]!.serverClose(1006);
    });
    conn!.close();
    const high = delaysWith(0.999, () => {
      conn = connectLive(info, "p", { WS, staleMs: 0, reconnectBaseMs: 1000, reconnectMaxMs: 8000 });
      created[1]!.open();
      created[1]!.serverClose(1006);
    });
    conn!.close();
    expect(low).toEqual([1000]);
    expect(high[0]!).toBeGreaterThan(1400);
    expect(high[0]!).toBeLessThan(1500);
  });

  test("the network coming back cuts a pending backoff short", async () => {
    const { created, WS } = factory();
    const conn = connectLive(info, "p", { WS, staleMs: 0, reconnectBaseMs: 60_000, reconnectMaxMs: 60_000 });
    created[0]!.open();
    created[0]!.serverClose(1006);
    expect(created).toHaveLength(1); // waiting out a minute
    globalThis.dispatchEvent(new Event("online"));
    expect(created).toHaveLength(2);
    // An open connection is left alone.
    created[1]!.open();
    globalThis.dispatchEvent(new Event("online"));
    expect(created).toHaveLength(2);
    conn.close();
    // A closed connection stops listening.
    globalThis.dispatchEvent(new Event("online"));
    expect(created).toHaveLength(2);
  });
});

describe("connectLive: acknowledged writes (protocol 4)", () => {
  const setup = (opts: Parameters<typeof connectLive>[2] = {}) => {
    const created: MockWS[] = [];
    const WS = function (url: string) {
      const s = new MockWS(url);
      created.push(s);
      return s;
    } as unknown as typeof WebSocket;
    const conn = connectLive(info, "p1", { WS, staleMs: 0, reconnectBaseMs: 5, ackTimeoutMs: 1000, ...opts });
    let delivery: ReadonlyMap<string, string> = new Map();
    let changes = 0;
    conn.onDelivery((d) => {
      delivery = d;
      changes++;
    });
    let refusals: ReadonlyMap<string, { reason: string; at: number }> = new Map();
    conn.onRefusals((r) => (refusals = r));
    const sock = () => created[created.length - 1]!;
    /** The server side of a connection: open, say whether it acks, send its state. */
    const connect = (acks = true) => {
      sock().open();
      if (acks) sock().deliverText(JSON.stringify({ t: "acks" }));
      sock().deliver(Y.encodeStateAsUpdate(new Y.Doc()));
    };
    const vote = (option: string) => conn.doc.getMap("plugin:vote").set("p1", option);
    const ack = (n: number, refused = false) =>
      sock().deliverText(JSON.stringify(refused ? { t: "ack", n, refused: true } : { t: "ack", n }));
    return { conn, created, sock, connect, vote, ack, delivery: () => delivery, changes: () => changes, refusals: () => refusals };
  };

  test("a write reads `sending` until its frame is acknowledged, then `received`", () => {
    const t = setup();
    t.connect();
    expect(t.delivery().size).toBe(0);
    t.vote("A"); // frame 2: the state went out as frame 1
    expect(t.sock().sent.length).toBe(2);
    expect(t.delivery().get("plugin:vote")).toBe("sending");
    t.ack(1); // the state frame: the vote is not in it
    expect(t.delivery().get("plugin:vote")).toBe("sending");
    t.ack(2);
    expect(t.delivery().get("plugin:vote")).toBe("received");
    // the next write on the same root starts over
    t.vote("B");
    expect(t.delivery().get("plugin:vote")).toBe("sending");
    t.ack(3);
    expect(t.delivery().get("plugin:vote")).toBe("received");
    t.conn.close();
  });

  test("an ack that does not come in time: `offline`; the write goes out with the next connection and is acknowledged there", async () => {
    const t = setup();
    t.connect();
    t.vote("A");
    await advance(999);
    expect(t.delivery().get("plugin:vote")).toBe("sending");
    await advance(2);
    expect(t.delivery().get("plugin:vote")).toBe("offline");
    // the watchdog (or the network) ends the silent connection; the next one resends
    t.sock().serverClose(1006);
    await advance(30);
    expect(t.created.length).toBe(2);
    t.connect();
    // the vote travels in the new connection's first frame, the whole state
    const resent = new Y.Doc();
    Y.applyUpdate(resent, t.sock().sent[0]!);
    expect(resent.getMap("plugin:vote").get("p1")).toBe("A");
    expect(t.delivery().get("plugin:vote")).toBe("sending");
    t.ack(1);
    expect(t.delivery().get("plugin:vote")).toBe("received");
    t.conn.close();
  });

  test("a write while the connection is down reads `offline` at once, then `sending` once a connection carries it", async () => {
    const t = setup();
    t.connect();
    t.sock().serverClose(1006);
    t.vote("A");
    expect(t.delivery().get("plugin:vote")).toBe("offline");
    await advance(30);
    t.connect();
    expect(t.delivery().get("plugin:vote")).toBe("sending");
    t.ack(1);
    expect(t.delivery().get("plugin:vote")).toBe("received");
    t.conn.close();
  });

  test("a pending write turns `offline` as soon as its connection drops", () => {
    const t = setup();
    t.connect();
    t.vote("A");
    expect(t.delivery().get("plugin:vote")).toBe("sending");
    t.sock().serverClose(1006);
    expect(t.delivery().get("plugin:vote")).toBe("offline");
    t.conn.close();
  });

  test("a refused frame is never `received`, even when only the ack says so (a deletion)", () => {
    const t = setup();
    t.connect();
    t.vote("A");
    t.ack(2, true);
    expect(t.delivery().has("plugin:vote")).toBe(false);
    t.conn.close();
  });

  test("a deletion alone leaves where the root stands", () => {
    const t = setup();
    t.connect();
    t.vote("A");
    t.ack(2);
    t.conn.doc.getMap("plugin:vote").delete("p1");
    expect(t.delivery().get("plugin:vote")).toBe("received");
    t.conn.close();
  });

  test("a server that does not say `acks`: nothing is reported, and connected keeps meaning received", () => {
    const t = setup();
    t.connect(false);
    t.vote("A");
    expect(t.delivery().size).toBe(0);
    expect(t.changes()).toBe(1); // the empty map, at once
    // an ack it never announced does not count either: the protocol has it come first
    t.conn.close();
  });

  test("moving to a server without acks drops the reports; one with acks brings them back", async () => {
    const t = setup();
    t.connect();
    t.vote("A");
    expect(t.delivery().get("plugin:vote")).toBe("sending");
    t.sock().serverClose(4004); // moved
    await advance(300);
    t.connect(false);
    expect(t.delivery().size).toBe(0);
    t.sock().serverClose(4004);
    await advance(300);
    t.connect(true);
    expect(t.delivery().get("plugin:vote")).toBe("sending");
    t.ack(1);
    expect(t.delivery().get("plugin:vote")).toBe("received");
    t.conn.close();
  });

  test("an ack from a connection given up on does not count on the next one", async () => {
    const t = setup({ staleMs: 100, connectTimeoutMs: 100 });
    t.connect();
    t.vote("A");
    const old = t.sock();
    old.hung = true;
    await advance(200); // silent: given up, a new connection is opened
    expect(t.created.length).toBe(2);
    old.deliverText(JSON.stringify({ t: "ack", n: 2 }));
    expect(t.delivery().get("plugin:vote")).not.toBe("received");
    t.conn.close();
  });

  test("a doc replacement after a refusal: writes not yet acknowledged count as refused, not as sending", () => {
    const t = setup();
    t.connect();
    t.vote("A"); // frame 2, refused
    t.conn.doc.getMap("plugin:other").set("k", 1); // frame 3, not processed yet
    t.sock().deliverText(JSON.stringify({ t: "refused", reason: "busy", roots: ["plugin:vote"] }));
    t.sock().deliverText(JSON.stringify({ t: "reset" }));
    t.sock().deliver(Y.encodeStateAsUpdate(new Y.Doc()));
    expect(t.delivery().size).toBe(0);
    expect(t.refusals().get("plugin:vote")?.reason).toBe("busy");
    expect(t.refusals().get("plugin:other")?.reason).toBe("busy");
    t.ack(2, true);
    t.ack(3);
    expect(t.delivery().size).toBe(0);
    t.conn.close();
  });
});

test("parseNotice reads `acks` and `ack`, and nothing malformed", () => {
  expect(parseNotice(JSON.stringify({ t: "acks" }))).toEqual({ t: "acks" });
  expect(parseNotice(JSON.stringify({ t: "ack", n: 7 }))).toEqual({ t: "ack", n: 7 });
  expect(parseNotice(JSON.stringify({ t: "ack", n: 7, refused: true }))).toEqual({ t: "ack", n: 7, refused: true });
  expect(parseNotice(JSON.stringify({ t: "ack", n: 7, refused: "yes" }))).toEqual({ t: "ack", n: 7 });
  for (const bad of [{ t: "ack" }, { t: "ack", n: 0 }, { t: "ack", n: -1 }, { t: "ack", n: 1.5 }, { t: "ack", n: "3" }]) {
    expect(parseNotice(JSON.stringify(bad))).toBeNull();
  }
});
