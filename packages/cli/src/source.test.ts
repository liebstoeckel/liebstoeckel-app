import { afterAll, describe, expect, test } from "bun:test";
import type { CheckpointRecord } from "@liebstoeckel/dev-server/sync";
import { SYNC_PROTOCOL } from "@liebstoeckel/dev-server/sync";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CliError } from "./output";
import {
  type SyncState,
  SyncError,
  addMissingDeckField,
  attributedMessage,
  checkFieldServer,
  checkpointsBetween,
  deckFieldFor,
  deckNotFound,
  fetchFiles,
  findDeckOrg,
  linkedAccess,
  filesWithMarkers,
  linkedState,
  orgPinned,
  planPull,
  readDeckField,
  resolveDeckLink,
  serverOrigin,
  withMarkers,
  writeDeckField,
  writeSyncState,
} from "./source";

const base = { "a.mdx": "1\n2\n3\n4\n5\n", "b.mdx": "b\n" };

describe("planPull", () => {
  test("in sync", () => {
    expect(planPull(base, base, base)).toEqual({ kind: "in-sync" });
  });

  test("only the live side moved: write locally, nothing to upload", () => {
    const live = { ...base, "a.mdx": "ONE\n2\n3\n4\n5\n" };
    expect(planPull(base, base, live)).toEqual({ kind: "merged", tree: live, writeLocal: true, upload: false });
  });

  test("both moved on different lines: merge, write and upload", () => {
    const local = { ...base, "a.mdx": "1\n2\n3\n4\nFIVE\n", "c.mdx": "c\n" };
    const live = { ...base, "a.mdx": "ONE\n2\n3\n4\n5\n" };
    const plan = planPull(base, local, live);
    expect(plan).toEqual({
      kind: "merged",
      tree: { "a.mdx": "ONE\n2\n3\n4\nFIVE\n", "b.mdx": "b\n", "c.mdx": "c\n" },
      writeLocal: true,
      upload: true,
    });
  });

  test("conflicts keep everything that merged and the local version of conflicting files", () => {
    const local = { "a.mdx": "1\nLOCAL\n3\n4\n5\n", "b.mdx": "b\n" };
    const live = { "a.mdx": "1\nLIVE\n3\n4\n5\n", "b.mdx": "B\n" };
    const plan = planPull(base, local, live);
    expect(plan.kind).toBe("conflict");
    if (plan.kind === "conflict") {
      expect(plan.conflicts.map((c) => c.path)).toEqual(["a.mdx"]);
      expect(plan.tree).toEqual({ "a.mdx": "1\nLOCAL\n3\n4\n5\n", "b.mdx": "B\n" });
    }
  });
});

describe("withMarkers", () => {
  // The markers come from the developer's Git; skip where there is none (the CI image).
  test.skipIf(!Bun.which("git"))("writes Git conflict markers", async () => {
    const out = await withMarkers("x\ny\n", "x\nLOCAL\n", "x\nLIVE\n");
    expect(out).toContain("<<<<<<< local");
    expect(out).toContain(">>>>>>> live");
    expect(filesWithMarkers({ "a.mdx": out, "b.mdx": "fine\n" })).toEqual(["a.mdx"]);
  });
});

const cp = (commit: string, ...names: string[]): CheckpointRecord => ({
  commit,
  parent: null,
  time: 0,
  authors: names.map((n) => ({ name: n, email: `${n.toLowerCase()}@x.io` })),
  message: "m",
  kind: "auto",
});

describe("attribution", () => {
  const history = [cp("c1", "Anna"), cp("c2", "Ben", "Anna"), cp("c3", "Cleo"), cp("c4", "Dev")];

  test("checkpointsBetween is exclusive of the start, inclusive of the end", () => {
    expect(checkpointsBetween(history, "c1", "c3").map((c) => c.commit)).toEqual(["c2", "c3"]);
    expect(checkpointsBetween(history, null, null).map((c) => c.commit)).toEqual(["c1", "c2", "c3", "c4"]);
    expect(checkpointsBetween(history, "c4", null)).toEqual([]);
  });

  test("attributedMessage credits others once and skips the committer", () => {
    const msg = attributedMessage(checkpointsBetween(history, null, "c3"), "anna@x.io");
    expect(msg).toBe("Live edits from liebstoeckel\n\nCo-authored-by: Ben <ben@x.io>\nCo-authored-by: Cleo <cleo@x.io>\n");
  });

  test("no trailers when nobody else edited", () => {
    expect(attributedMessage([cp("c1", "Anna")], "anna@x.io")).toBe("Live edits from liebstoeckel\n");
  });
});

describe("local files are safe", () => {
  const { mkdtempSync, rmSync, writeFileSync, existsSync } = require("node:fs") as typeof import("node:fs");
  const { tmpdir } = require("node:os") as typeof import("node:os");
  const { join } = require("node:path") as typeof import("node:path");

  test("writeTreeChanges refuses paths outside the deck; safeTree drops them", async () => {
    const { writeTreeChanges, safeTree } = await import("./source");
    const dir = mkdtempSync(join(tmpdir(), "src-safe-"));
    try {
      expect(() => writeTreeChanges(dir, {}, { "../evil.mdx": "x" })).toThrow("outside the deck");
      expect(existsSync(join(dir, "..", "evil.mdx"))).toBe(false);
      expect(safeTree({ "../evil.mdx": "x", "ok.mdx": "y" })).toEqual({ "ok.mdx": "y" });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("writeTreeChanges refuses to write through a symlinked folder", async () => {
    const { writeTreeChanges } = await import("./source");
    const { symlinkSync, mkdirSync } = require("node:fs") as typeof import("node:fs");
    const dir = mkdtempSync(join(tmpdir(), "src-link-"));
    const outside = mkdtempSync(join(tmpdir(), "src-outside-"));
    try {
      symlinkSync(outside, join(dir, "slides"), "dir");
      mkdirSync(join(dir, "ok"));
      expect(() => writeTreeChanges(dir, {}, { "slides/a.mdx": "x" })).toThrow("symlink");
      expect(existsSync(join(outside, "a.mdx"))).toBe(false);
      expect(writeTreeChanges(dir, {}, { "ok/b.mdx": "y" })).toEqual(["ok/b.mdx"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
      rmSync(outside, { recursive: true, force: true });
    }
  });

  test("an oversized source file is an error, not a deletion", async () => {
    const { readLocalTree } = await import("./source");
    const dir = mkdtempSync(join(tmpdir(), "src-big-"));
    try {
      writeFileSync(join(dir, "data.json"), "x".repeat(600 * 1024));
      expect(() => readLocalTree(dir)).toThrow("cannot be synced");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("attributedMessage strips header-breaking characters from names", () => {
    const msg = attributedMessage([cp("c1", "Eve\nCo-authored-by: Mallory")], null);
    // One trailer line: the injected newline is gone.
    expect(msg.split("\n").filter((l) => l.startsWith("Co-authored-by:"))).toHaveLength(1);
  });
});

describe("calls to the sync service", () => {
  /** A deck-sync stand-in answering with `replies` in turn, recording `v`. */
  function stub(replies: Array<() => Response>) {
    const versions: Array<string | null> = [];
    const srv = Bun.serve({
      port: 0,
      fetch(req) {
        versions.push(new URL(req.url).searchParams.get("v"));
        return (replies.shift() ?? replies.at(-1) ?? (() => new Response("gone", { status: 500 })))();
      },
    });
    const access = { url: `http://127.0.0.1:${srv.port}/d/deck1`, wsUrl: "", grant: "g", role: "edit" as const, expiresAt: Date.now() + 60_000 };
    return { srv, access, versions };
  }
  const moving = () => new Response("deck is moving, retry", { status: 503, headers: { "retry-after": "1" } });

  test("send the protocol version and wait out a deck moving between servers", async () => {
    const { srv, access, versions } = stub([moving, () => Response.json({ commit: "c1", files: { "a.mdx": "a\n" } })]);
    try {
      const started = Date.now();
      expect(await fetchFiles(access)).toEqual({ commit: "c1", files: { "a.mdx": "a\n" }, images: {} });
      expect(Date.now() - started).toBeGreaterThanOrEqual(900);
      expect(versions).toEqual([String(SYNC_PROTOCOL), String(SYNC_PROTOCOL)]);
    } finally {
      srv.stop(true);
    }
  });

  test("a protocol the service no longer speaks is an error that says how to update", async () => {
    const { srv, access } = stub([() => Response.json({ error: "This client is too old for the server." }, { status: 426 })]);
    try {
      const err = await fetchFiles(access).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(SyncError);
      expect((err as SyncError).status).toBe(426);
      expect((err as SyncError).message).toBe("This client is too old for the server. Run `liebstoeckel update`.");
    } finally {
      srv.stop(true);
    }
  });
});

describe("pulling the deck's images", () => {
  const { mkdtempSync, readFileSync, writeFileSync, mkdirSync, existsSync, symlinkSync, rmSync } = require("node:fs") as typeof import("node:fs");
  const { join } = require("node:path") as typeof import("node:path");
  const { tmpdir } = require("node:os") as typeof import("node:os");
  const bytesOf = (s: string) => new TextEncoder().encode(s);

  function images(store: Record<string, Uint8Array>) {
    const asked: string[] = [];
    const srv = Bun.serve({
      port: 0,
      fetch(req) {
        const hash = new URL(req.url).pathname.split("/").at(-1)!;
        asked.push(hash);
        if (req.headers.get("authorization") !== "Bearer g") return new Response("no", { status: 401 });
        const b = store[hash];
        return b ? new Response(b as Uint8Array<ArrayBuffer>) : new Response("no", { status: 404 });
      },
    });
    const access = { url: `http://127.0.0.1:${srv.port}/d/deck1`, wsUrl: "", grant: "g", role: "edit" as const, expiresAt: Date.now() + 60_000 };
    return { srv, access, asked };
  }

  test("writes what the folder lacks, keeps a changed copy, removes what the deck dropped", async () => {
    const { imageHash, pullImages } = await import("./source");
    const a = bytesOf("picture a");
    const b = bytesOf("picture b");
    const old = bytesOf("picture old");
    const [ha, hb, ho] = [imageHash(a), imageHash(b), imageHash(old)];
    const { srv, access, asked } = images({ [ha]: a, [hb]: b });
    const dir = mkdtempSync(join(tmpdir(), "pull-images-"));
    try {
      mkdirSync(join(dir, "assets"));
      writeFileSync(join(dir, "assets/same.webp"), a);
      writeFileSync(join(dir, "assets/mine.webp"), bytesOf("my own edit"));
      writeFileSync(join(dir, "assets/gone.webp"), old);
      const r = await pullImages(dir, { "assets/mine.webp": ha, "assets/gone.webp": ho }, { "assets/same.webp": ha, "assets/new.webp": hb, "assets/mine.webp": hb }, access);
      expect(r).toEqual({ written: ["assets/new.webp"], removed: ["assets/gone.webp"], kept: ["assets/mine.webp"] });
      expect(readFileSync(join(dir, "assets/new.webp"))).toEqual(Buffer.from(b));
      expect(existsSync(join(dir, "assets/gone.webp"))).toBe(false);
      expect(asked).toEqual([hb]);
    } finally {
      srv.stop(true);
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("refuses bytes that do not match their hash, and a path through a symlink", async () => {
    const { imageHash, pullImages } = await import("./source");
    const a = bytesOf("picture a");
    const { srv, access } = images({ [imageHash(a)]: bytesOf("something else") });
    const dir = mkdtempSync(join(tmpdir(), "pull-images-"));
    const outside = mkdtempSync(join(tmpdir(), "pull-outside-"));
    try {
      await expect(pullImages(dir, {}, { "assets/a.webp": imageHash(a) }, access)).rejects.toThrow("did not match its hash");
      symlinkSync(outside, join(dir, "link"));
      await expect(pullImages(dir, {}, { "link/a.webp": imageHash(a) }, access)).rejects.toThrow("symlink");
      expect(existsSync(join(outside, "a.webp"))).toBe(false);
    } finally {
      srv.stop(true);
      rmSync(dir, { recursive: true, force: true });
      rmSync(outside, { recursive: true, force: true });
    }
  });

  test("only safe image paths and well-formed hashes are taken from the server", async () => {
    const { fetchFiles } = await import("./source");
    const h = "abcdefghijABCDEFGHIJ_-";
    const srv = Bun.serve({ port: 0, fetch: () => Response.json({ commit: "c1", files: {}, assets: { "assets/a.webp": { hash: h }, "../x.webp": { hash: h }, "assets/b.tsx": { hash: h }, "assets/c.png": { hash: "../../x" } } }) });
    try {
      const access = { url: `http://127.0.0.1:${srv.port}/d/deck1`, wsUrl: "", grant: "g", role: "edit" as const, expiresAt: Date.now() + 60_000 };
      expect((await fetchFiles(access)).images).toEqual({ "assets/a.webp": h });
    } finally {
      srv.stop(true);
    }
  });
});

describe("the deck id in package.json", () => {
  const { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } = require("node:fs") as typeof import("node:fs");
  const dirs: string[] = [];
  const folder = (pkg?: string) => {
    const dir = mkdtempSync(join(tmpdir(), "deck-field-"));
    dirs.push(dir);
    if (pkg !== undefined) writeFileSync(join(dir, "package.json"), pkg);
    return dir;
  };
  const state = (deckId: string): SyncState => ({ deckId, api: "https://app.example", base: "c1", committed: "c1" });
  afterAll(() => {
    for (const d of dirs) rmSync(d, { recursive: true, force: true });
  });

  test("written with the server, keeping every other key, the order, the indentation and the newline", () => {
    const original = '{\n    "name": "talk",\n    "liebstoeckel": {\n        "migrationOptOut": ["x"]\n    },\n    "scripts": {\n        "dev": "liebstoeckel dev"\n    }\n}\n';
    const dir = folder(original);
    expect(writeDeckField(dir, deckFieldFor("d1", "https://app.example"))).toBe("written");
    const text = readFileSync(join(dir, "package.json"), "utf8");
    expect(text).toBe(
      '{\n    "name": "talk",\n    "liebstoeckel": {\n        "migrationOptOut": [\n            "x"\n        ],\n        "deck": "d1",\n        "server": "https://app.example"\n    },\n    "scripts": {\n        "dev": "liebstoeckel dev"\n    }\n}\n',
    );
    expect(readDeckField(dir)).toEqual({ deck: "d1", server: "https://app.example" });
    // The same field again leaves the file alone.
    expect(writeDeckField(dir, deckFieldFor("d1", "https://app.example"))).toBe("unchanged");
  });

  test("a new field goes last; tabs, CRLF and a missing final newline stay as they were", () => {
    const dir = folder('{\r\n\t"name": "talk",\r\n\t"private": true\r\n}');
    expect(writeDeckField(dir, { deck: "d1" })).toBe("written");
    expect(readFileSync(join(dir, "package.json"), "utf8")).toBe('{\r\n\t"name": "talk",\r\n\t"private": true,\r\n\t"liebstoeckel": {\r\n\t\t"deck": "d1"\r\n\t}\r\n}');
    expect(readDeckField(dir)).toEqual({ deck: "d1" });
  });

  test("no package.json, or one that does not parse, is left alone", () => {
    const none = folder();
    expect(writeDeckField(none, { deck: "d1" })).toBe("missing");
    const broken = folder('{\n<<<<<<< local\n  "name": "a"\n=======\n  "name": "b"\n>>>>>>> live\n}\n');
    expect(writeDeckField(broken, { deck: "d1" })).toBe("invalid");
    expect(readFileSync(join(broken, "package.json"), "utf8")).toContain("<<<<<<< local");
    expect(readDeckField(broken)).toBeNull();
  });

  test("a malformed field is an error, not a guess", () => {
    expect(() => readDeckField(folder('{ "liebstoeckel": { "deck": 42 } }'))).toThrow("liebstoeckel.deck");
    expect(() => readDeckField(folder('{ "liebstoeckel": { "deck": "d1", "server": "ftp://x" } }'))).toThrow("liebstoeckel.server");
    // Other liebstoeckel settings without a deck do not link the folder.
    expect(readDeckField(folder('{ "liebstoeckel": { "migrationOptOut": [] } }'))).toBeNull();
  });

  test("read order: the field, then the sync state, then nothing (push falls back to the name)", () => {
    const both = folder('{ "liebstoeckel": { "deck": "d1" } }');
    writeSyncState(both, state("d1"));
    expect(resolveDeckLink(both)).toMatchObject({ deckId: "d1", from: "package.json", state: { base: "c1" } });

    const onlyState = folder('{ "name": "talk" }');
    writeSyncState(onlyState, state("d2"));
    expect(resolveDeckLink(onlyState)).toMatchObject({ deckId: "d2", from: "sync-state", field: null });

    expect(resolveDeckLink(folder('{ "name": "talk" }'))).toBeNull();
  });

  test("a field and a sync state naming different decks stop with both ids", () => {
    const dir = folder('{ "liebstoeckel": { "deck": "d1" } }');
    writeSyncState(dir, state("d2"));
    let error: unknown;
    try {
      resolveDeckLink(dir);
    } catch (err) {
      error = err;
    }
    expect(error).toBeInstanceOf(CliError);
    const e = error as CliError;
    expect(e.code).toBe("deck_mismatch");
    expect(e.message).toContain("d1");
    expect(e.message).toContain("d2");
    expect(e.hint).toContain(".liebstoeckel/sync.json");
    expect(e.details).toEqual({ packageJson: "d1", syncState: "d2" });
  });

  test("a fresh clone (the field, no sync state) starts with no checkpoint", () => {
    const dir = folder('{ "liebstoeckel": { "deck": "d1", "server": "https://app.example" } }');
    const link = resolveDeckLink(dir)!;
    expect(link).toMatchObject({ deckId: "d1", from: "package.json", state: null });
    expect(linkedState(link, { api: "https://app.example", org: "acme" })).toEqual({
      deckId: "d1",
      api: "https://app.example",
      org: "acme",
      base: null,
      committed: null,
    });
  });

  test("a folder linked only by its sync state gets the field, with edit access only", () => {
    const dir = folder('{\n  "name": "talk"\n}\n');
    mkdirSync(join(dir, "slides"));
    writeSyncState(dir, state("d2"));
    const link = resolveDeckLink(dir)!;
    const cloud = { api: "https://app.example", token: "t" };
    expect(addMissingDeckField(dir, link, cloud, "read")).toBeNull();
    expect(readDeckField(dir)).toBeNull();
    expect(addMissingDeckField(dir, link, cloud, "edit")).toBe("written");
    expect(readDeckField(dir)).toEqual({ deck: "d2", server: "https://app.example" });
    // Linked by the field now: nothing more to add.
    expect(addMissingDeckField(dir, resolveDeckLink(dir)!, cloud, "edit")).toBeNull();
  });
});

describe("no checkpoint yet: a pull merges from the start and keeps both sides", () => {
  test("files only one side has are kept, identical files stay, differing ones conflict", () => {
    const local = { "package.json": "{}\n", "slides/mine.mdx": "mine\n", "slides/same.mdx": "same\n", "slides/both.mdx": "local\n" };
    const live = { "package.json": "{}\n", "slides/theirs.mdx": "theirs\n", "slides/same.mdx": "same\n", "slides/both.mdx": "live\n" };
    const plan = planPull({}, local, live);
    expect(plan.kind).toBe("conflict");
    if (plan.kind !== "conflict") return;
    expect(plan.conflicts).toEqual([{ path: "slides/both.mdx", kind: "add" }]);
    // Nothing silently picked: the local version stays until markers are written.
    expect(plan.tree).toEqual({ "package.json": "{}\n", "slides/mine.mdx": "mine\n", "slides/theirs.mdx": "theirs\n", "slides/same.mdx": "same\n", "slides/both.mdx": "local\n" });
  });

  test("without a differing file it merges, writing the cloud's files and uploading the folder's", () => {
    const plan = planPull({}, { "a.mdx": "a\n" }, { "b.mdx": "b\n" });
    expect(plan).toEqual({ kind: "merged", tree: { "a.mdx": "a\n", "b.mdx": "b\n" }, writeLocal: true, upload: true });
  });
});

describe("a server named by package.json never gets another server's sign-in", () => {
  test("origins: https anywhere, http only to this machine", () => {
    expect(serverOrigin("https://app.example/")).toBe("https://app.example");
    expect(serverOrigin("https://app.example:8443/some/path")).toBe("https://app.example:8443");
    expect(serverOrigin("http://localhost:3000")).toBe("http://localhost:3000");
    expect(serverOrigin("http://127.0.0.1:4000/")).toBe("http://127.0.0.1:4000");
    expect(serverOrigin("http://app.example")).toBeNull();
    expect(serverOrigin("ftp://app.example")).toBeNull();
    expect(serverOrigin("not a url")).toBeNull();
  });

  test("the same origin passes, whatever the trailing slash or path", () => {
    expect(() => checkFieldServer("https://app.example", "https://app.example")).not.toThrow();
    expect(() => checkFieldServer("https://app.example/", "https://app.example")).not.toThrow();
    expect(() => checkFieldServer("https://app.example/api", "https://APP.example/")).not.toThrow();
    expect(() => checkFieldServer("http://127.0.0.1:4000", "http://127.0.0.1:4000/")).not.toThrow();
  });

  const refusal = (fn: () => void): CliError => {
    try {
      fn();
    } catch (err) {
      if (err instanceof CliError) return err;
      throw err;
    }
    throw new Error("expected a refusal");
  };

  test("another host, port or scheme is refused with a sign-in hint for the field's server", () => {
    for (const [field, creds] of [
      ["https://evil.example", "https://app.example"],
      ["https://app.example:8443", "https://app.example"],
      ["https://app.example.evil.example", "https://app.example"],
      ["http://localhost:3000", "https://app.example"],
    ] as const) {
      const e = refusal(() => checkFieldServer(field, creds));
      expect(e.code).toBe("server_mismatch");
      expect(e.hint).toBe(`liebstoeckel login --api ${new URL(field).origin}`);
      expect(e.message).toContain("app.example");
    }
  });

  test("plain http to another machine is refused even when signed in there", () => {
    const e = refusal(() => checkFieldServer("http://app.example", "http://app.example"));
    expect(e.code).toBe("insecure_server");
  });
});

describe("a deck in any of the user's workspaces is found by its id", () => {
  /** A control plane with a personal workspace (the default) and two teams; the deck
   *  `deck1` is in `team-b` only, `deck2` in `me` without a live source. */
  function controlPlane() {
    const asked: Array<{ path: string; org: string | null }> = [];
    const srv = Bun.serve({
      port: 0,
      fetch(req) {
        const path = new URL(req.url).pathname;
        const org = req.headers.get("x-org-slug");
        asked.push({ path, org });
        if (path === "/api/v1/orgs") {
          return Response.json({
            active: { slug: "me", name: "Me", role: "owner", personal: true, plan: "free" },
            orgs: [{ slug: "me", name: "Me", personal: true }, { slug: "team-a", name: "A", personal: false }, { slug: "team-b", name: "B", personal: false }],
          });
        }
        const where = (org ?? "me");
        if (path === "/api/v1/decks/deck1") return where === "team-b" ? Response.json({ deck: { id: "deck1", title: "T" } }) : Response.json({ error: "not found" }, { status: 404 });
        if (path === "/api/v1/decks/deck1/source") {
          return where === "team-b"
            ? Response.json({ url: "http://sync/d/deck1", wsUrl: "ws://sync/d/deck1", grant: "g", role: "edit", expiresAt: Date.now() + 60_000 })
            : Response.json({ error: "not found" }, { status: 404 });
        }
        if (path === "/api/v1/decks/deck2/source") {
          return Response.json({ error: where === "me" ? "this deck has no live source" : "not found" }, { status: 404 });
        }
        return Response.json({ error: "not found" }, { status: 404 });
      },
    });
    const cloud = { api: `http://127.0.0.1:${srv.port}`, token: "tok" };
    return { srv, cloud, asked };
  }

  test("a fresh clone (no --org, no sync state) finds the deck in a team that is not the default", async () => {
    const { srv, cloud, asked } = controlPlane();
    try {
      const { cloud: found, access } = await linkedAccess(cloud, "deck1", false);
      expect(found.org).toBe("team-b");
      expect(access.url).toBe("http://sync/d/deck1");
      // The default workspace was asked once, and not asked again during the search.
      expect(asked.filter((a) => a.path === "/api/v1/decks/deck1").map((a) => a.org).sort()).toEqual(["team-a", "team-b"]);
      // Kept for the next run, so it asks that workspace first.
      const link = { deckId: "deck1", from: "package.json" as const, field: { deck: "deck1" }, state: null };
      expect(linkedState(link, found).org).toBe("team-b");
      const state: SyncState = { deckId: "deck1", api: cloud.api, base: "c1", committed: null };
      expect(linkedState({ ...link, state }, found)).toEqual({ ...state, org: "team-b" });
    } finally {
      srv.stop(true);
    }
  });

  test("the account's default workspace (orgs use) is searched past too", async () => {
    const { srv, cloud } = controlPlane();
    try {
      expect((await linkedAccess({ ...cloud, org: "team-a" }, "deck1", false)).cloud.org).toBe("team-b");
      expect(await findDeckOrg({ ...cloud, org: "team-a" }, "deck1", "team-a")).toBe("team-b");
    } finally {
      srv.stop(true);
    }
  });

  test("a workspace fixed by --org or the sync state is not searched past, and the refusal names the deck and --org", async () => {
    const { srv, cloud, asked } = controlPlane();
    try {
      const err = await linkedAccess({ ...cloud, org: "team-a" }, "deck1", true).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(CliError);
      expect((err as CliError).code).toBe("not_found");
      expect((err as CliError).message).toBe("no deck deck1 in the workspace team-a");
      expect((err as CliError).hint).toContain("--org <slug>");
      expect(asked.some((a) => a.path === "/api/v1/orgs")).toBe(false);
    } finally {
      srv.stop(true);
    }
  });

  test("a deck in none of the workspaces: the refusal says so, with the deck id and --org", async () => {
    const { srv, cloud } = controlPlane();
    try {
      const err = (await linkedAccess(cloud, "nope", false).catch((e: unknown) => e)) as CliError;
      expect(err.message).toBe("no deck nope in any of your workspaces");
      expect(err.hint).toContain("--org <slug>");
      expect(err.details).toEqual({ deckId: "nope" });
    } finally {
      srv.stop(true);
    }
  });

  test("a deck the workspace holds without a live source answers as before, with no search", async () => {
    const { srv, cloud, asked } = controlPlane();
    try {
      const err = await linkedAccess(cloud, "deck2", false).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(SyncError);
      expect((err as SyncError).message).toBe("this deck has no live source");
      expect(asked.some((a) => a.path === "/api/v1/orgs")).toBe(false);
    } finally {
      srv.stop(true);
    }
  });

  test("the workspace is fixed by --org or a recorded one, never by the account default", () => {
    const link = { deckId: "d", from: "package.json" as const, field: { deck: "d" }, state: null };
    const state: SyncState = { deckId: "d", api: "https://app.example", base: null, committed: null };
    expect(orgPinned({}, link)).toBe(false);
    expect(orgPinned({ org: "t" }, link)).toBe(true);
    expect(orgPinned({}, { ...link, state })).toBe(false);
    expect(orgPinned({}, { ...link, state: { ...state, org: "t" } })).toBe(true);
    expect(deckNotFound("d", "t").message).toBe("no deck d in the workspace t");
  });
});
