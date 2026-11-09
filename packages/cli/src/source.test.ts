import { describe, expect, test } from "bun:test";
import type { CheckpointRecord } from "@liebstoeckel/dev-server/sync";
import { SYNC_PROTOCOL } from "@liebstoeckel/dev-server/sync";
import { SyncError, attributedMessage, checkpointsBetween, fetchFiles, filesWithMarkers, planPull, withMarkers } from "./source";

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
