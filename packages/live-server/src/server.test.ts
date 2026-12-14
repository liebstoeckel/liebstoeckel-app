import { test, expect, describe, afterEach } from "bun:test";
import * as Y from "yjs";
import { startServer, type LiveServer } from "./server";
import { embedManifest, encodeServerBundle, type PluginManifest } from "./manifest";
import { classifyTargetPath } from "./cli";

const BASE_HTML = "<html><head><title>deck</title></head><body><div id=root></div></body></html>";

let live: LiveServer | null = null;
afterEach(() => {
  live?.stop();
  live = null;
});

const wsRecv = (url: string): Promise<{ ws: WebSocket; first: Promise<Uint8Array> }> =>
  new Promise((res, rej) => {
    const ws = new WebSocket(url);
    ws.binaryType = "arraybuffer";
    const first = new Promise<Uint8Array>((r) => {
      ws.addEventListener("message", (e) => r(new Uint8Array(e.data as ArrayBuffer)), { once: true });
    });
    ws.addEventListener("open", () => res({ ws, first }));
    ws.addEventListener("error", rej);
  });

describe("startServer HTTP gating", () => {
  test("serves deck with bootstrap for valid token, 403 for invalid", async () => {
    live = await startServer({ html: BASE_HTML, hostname: "127.0.0.1", publicHost: "127.0.0.1" });
    const ok = await fetch(`${live.baseUrl}/?t=${live.session.viewerToken}`);
    const body = await ok.text();
    expect(ok.status).toBe(200);
    expect(body).toContain("window.__LIEBSTOECKEL_LIVE__");
    expect(body).toContain('"role":"viewer"');
    expect(body).toContain('"viewer":"http'); // read-only link for the QR

    const bad = await fetch(`${live.baseUrl}/?t=wrong`);
    expect(bad.status).toBe(403);
  });
});

describe("WebSocket relay over the wire", () => {
  test("two clients sync a Yjs change through the server", async () => {
    live = await startServer({ html: BASE_HTML, hostname: "127.0.0.1", publicHost: "127.0.0.1" });
    const url = `ws://127.0.0.1:${live.port}/sync?t=${live.session.viewerToken}`;

    const a = await wsRecv(url);
    await a.first; // initial full-state
    const b = await wsRecv(url);
    await b.first;

    const got = new Promise<Uint8Array>((r) =>
      b.ws.addEventListener("message", (e) => r(new Uint8Array(e.data as ArrayBuffer)), { once: true }),
    );

    // client A produces a Yjs update and sends it
    const local = new Y.Doc();
    local.getMap("plugin:poll").set("v", 42);
    a.ws.send(new Uint8Array(Y.encodeStateAsUpdate(local)));

    const update = await got;
    const mirror = new Y.Doc();
    Y.applyUpdate(mirror, update);
    expect(mirror.getMap("plugin:poll").get("v")).toBe(42);
    expect(live.hub.doc.getMap("plugin:poll").get("v")).toBe(42);

    a.ws.close();
    b.ws.close();
  });

  test("WS rejects an invalid token", async () => {
    live = await startServer({ html: BASE_HTML, hostname: "127.0.0.1", publicHost: "127.0.0.1" });
    const res = await fetch(`${live.baseUrl}/sync?t=bad`, { headers: { upgrade: "websocket" } });
    expect(res.status).toBe(403);
  });
});

describe("server plugin rehydration", () => {
  test("runs an embedded server bundle against the shared doc on startup", async () => {
    const manifest: PluginManifest = {
      v: 1,
      plugins: [
        {
          name: "@acme/seed",
          version: "1.0.0",
          hasServer: true,
          // server bundle: seed the doc on session start
          server: encodeServerBundle(
            `export default (ctx) => { ctx.doc.getMap("plugin:seed").set("ready", true); };`,
          ),
        },
      ],
    };
    const html = embedManifest(BASE_HTML, manifest);
    live = await startServer({ html, hostname: "127.0.0.1", publicHost: "127.0.0.1" });
    expect(live.serverPlugins).toEqual(["@acme/seed"]);
    expect(live.hub.doc.getMap("plugin:seed").get("ready")).toBe(true);
  });
});

describe("classifyTargetPath", () => {
  test("detects html vs project vs unknown", () => {
    expect(classifyTargetPath("deck.html", false)).toBe("html");
    expect(classifyTargetPath("/x/package.json", false)).toBe("project");
    expect(classifyTargetPath("/x/deck-dir", true)).toBe("project");
    expect(classifyTargetPath("notes.txt", false)).toBe("unknown");
  });
});

describe("startServer live protocol version", () => {
  test("a socket below the minimum version is closed with 4005; a current one syncs", async () => {
    live = await startServer({ html: BASE_HTML, hostname: "127.0.0.1", publicHost: "127.0.0.1" });
    const sync = `ws://127.0.0.1:${live.port}/sync?t=${live.session.viewerToken}`;
    const closed = await new Promise<number>((res) => {
      const ws = new WebSocket(`${sync}&v=0`);
      ws.addEventListener("close", (e) => res(e.code));
    });
    expect(closed).toBe(4005);
    const { ws } = await wsRecv(`${sync}&v=1`);
    ws.close();
  });
});

describe("the audience count on the LAN server", () => {
  test("a presenter hears how many viewers are connected; viewers hear nothing", async () => {
    live = await startServer({ html: BASE_HTML, hostname: "127.0.0.1", publicHost: "127.0.0.1" });
    const listen = async (token: string) => {
      const ws = new WebSocket(`ws://127.0.0.1:${live!.port}/sync?t=${token}&v=3`);
      const texts: Array<Record<string, unknown>> = [];
      ws.addEventListener("message", (e) => typeof e.data === "string" && texts.push(JSON.parse(e.data)));
      await new Promise((r) => ws.addEventListener("open", r));
      return { ws, texts };
    };
    const until = async (check: () => boolean) => {
      for (let i = 0; i < 200 && !check(); i++) await Bun.sleep(20);
      expect(check()).toBe(true);
    };
    const presenter = await listen(live.session.presenterToken);
    await until(() => presenter.texts.length === 1);
    expect(presenter.texts[0]).toEqual({ t: "audience", n: 0 });
    const viewer = await listen(live.session.viewerToken);
    await until(() => presenter.texts.at(-1)?.n === 1);
    viewer.ws.close();
    await until(() => presenter.texts.at(-1)?.n === 0);
    expect(viewer.texts).toEqual([]);
    presenter.ws.close();
  });
});

describe("acknowledged writes on the LAN server (protocol 4)", () => {
  /** Open a socket and keep every frame it gets, text (parsed) and binary, in order. */
  const listen = async (url: string) => {
    const ws = new WebSocket(url);
    ws.binaryType = "arraybuffer";
    const frames: Array<Record<string, unknown> | "binary"> = [];
    ws.addEventListener("message", (e) => frames.push(typeof e.data === "string" ? JSON.parse(e.data) : "binary"));
    await new Promise((r) => ws.addEventListener("open", r));
    return { ws, frames };
  };
  const until = async (check: () => boolean) => {
    for (let i = 0; i < 200 && !check(); i++) await Bun.sleep(20);
    expect(check()).toBe(true);
  };
  /** One client's votes, each an update on its own doc, so a later vote replaces an earlier one. */
  const voter = () => {
    const mine = new Y.Doc();
    return (v: string) => {
      const before = Y.encodeStateVector(mine);
      mine.getMap("plugin:poll").set("v", v);
      return new Uint8Array(Y.encodeStateAsUpdate(mine, before));
    };
  };

  test("`acks` before the session state, then one ack per binary frame counted from 1, an oversized one refused", async () => {
    live = await startServer({ html: BASE_HTML, hostname: "127.0.0.1", publicHost: "127.0.0.1" });
    const sync = `ws://127.0.0.1:${live.port}/sync?t=${live.session.viewerToken}`;
    const c = await listen(`${sync}&v=4`);
    await until(() => c.frames.includes("binary"));
    expect(c.frames[0]).toEqual({ t: "acks" });
    expect(c.frames[1]).toBe("binary");
    const vote = voter();
    c.ws.send(vote("A"));
    c.ws.send(new Uint8Array(4 * 1024 * 1024 + 1)); // over the frame cap
    c.ws.send(vote("B"));
    await until(() => c.frames.filter((f) => f !== "binary" && f.t === "ack").length === 3);
    expect(c.frames.filter((f) => f !== "binary" && f.t === "ack")).toEqual([
      { t: "ack", n: 1 },
      { t: "ack", n: 2, refused: true },
      { t: "ack", n: 3 },
    ]);
    expect(live.hub.doc.getMap("plugin:poll").get("v")).toBe("B");
    c.ws.close();
  });

  test("a protocol 3 client hears neither `acks` nor `ack`, and its writes still apply", async () => {
    live = await startServer({ html: BASE_HTML, hostname: "127.0.0.1", publicHost: "127.0.0.1" });
    const c = await listen(`ws://127.0.0.1:${live.port}/sync?t=${live.session.viewerToken}&v=3`);
    c.ws.send(voter()("A"));
    await until(() => live!.hub.doc.getMap("plugin:poll").get("v") === "A");
    await Bun.sleep(50);
    expect(c.frames).toEqual(["binary"]);
    c.ws.close();
  });
});
