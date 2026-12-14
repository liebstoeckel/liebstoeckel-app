import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as Y from "yjs";
import { LiveMirror, listSourcePaths } from "./live-mirror.ts";
import { type SyncClient, applyTree, readTree, setFile } from "./sync.ts";
import { Awareness } from "y-protocols/awareness";

const dirs: string[] = [];
const mirrors: LiveMirror[] = [];
afterEach(() => {
  for (const m of mirrors.splice(0)) m.stop();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** A mirror over a local document, standing in for a connected client. */
function setup(files: Record<string, string>) {
  const dir = mkdtempSync(join(tmpdir(), "live-mirror-"));
  dirs.push(dir);
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(join(dir, path, ".."), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
  const doc = new Y.Doc();
  applyTree(doc, files);
  const client = { doc, awareness: new Awareness(doc) } as unknown as SyncClient;
  const lines: string[] = [];
  const mirror = new LiveMirror({ dir, client, pollMs: 60_000, log: (l) => lines.push(l) });
  mirrors.push(mirror);
  mirror.start();
  return { dir, doc, mirror, lines };
}

const read = (dir: string, path: string) => readFileSync(join(dir, path), "utf8");

describe("LiveMirror", () => {
  test("writes remote edits, new files and deletions to disk", () => {
    const { dir, doc, lines } = setup({ "slides/a.mdx": "one\n", "b.mdx": "b\n" });
    const remote = new Y.Doc();
    Y.applyUpdate(remote, Y.encodeStateAsUpdate(doc));
    setFile(remote, "slides/a.mdx", "ONE\n");
    setFile(remote, "slides/new.mdx", "new\n");
    remote.getMap("files").delete("b.mdx");
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(remote, Y.encodeStateVector(doc)), "remote");
    expect(read(dir, "slides/a.mdx")).toBe("ONE\n");
    expect(read(dir, "slides/new.mdx")).toBe("new\n");
    expect(existsSync(join(dir, "b.mdx"))).toBe(false);
    expect(lines.some((l) => l.startsWith("slides/a.mdx changed"))).toBe(true);
  });

  test("sends local changes as edits and does not echo its own writes", () => {
    const { dir, doc, mirror } = setup({ "a.mdx": "alpha\nbeta\n" });
    const updates: unknown[] = [];
    doc.on("update", (_u, origin) => updates.push(origin));
    writeFileSync(join(dir, "a.mdx"), "alpha\nBETA\n");
    writeFileSync(join(dir, "c.tsx"), "export {}\n");
    writeFileSync(join(dir, "image.png"), "binary");
    mirror.poll();
    expect(readTree(doc)).toEqual({ "a.mdx": "alpha\nBETA\n", "c.tsx": "export {}\n" });
    const count = updates.length;
    mirror.poll();
    expect(updates.length).toBe(count);
  });

  test("merges when the file and the document both moved", () => {
    const { dir, doc, mirror } = setup({ "a.mdx": "1\n2\n3\n4\n5\n" });
    writeFileSync(join(dir, "a.mdx"), "ONE\n2\n3\n4\n5\n");
    const remote = new Y.Doc();
    Y.applyUpdate(remote, Y.encodeStateAsUpdate(doc));
    setFile(remote, "a.mdx", "1\n2\n3\n4\nFIVE\n");
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(remote, Y.encodeStateVector(doc)), "remote");
    mirror.poll();
    expect(read(dir, "a.mdx")).toBe("ONE\n2\n3\n4\nFIVE\n");
    expect(readTree(doc)["a.mdx"]).toBe("ONE\n2\n3\n4\nFIVE\n");
  });

  test("a local deletion removes the file from the document", () => {
    const { dir, doc, mirror } = setup({ "a.mdx": "a\n", "b.mdx": "b\n" });
    rmSync(join(dir, "b.mdx"));
    mirror.poll();
    expect(readTree(doc)).toEqual({ "a.mdx": "a\n" });
  });

  test("listSourcePaths skips dependencies, dev state and binaries", () => {
    const { dir } = setup({ "a.mdx": "a\n" });
    mkdirSync(join(dir, "node_modules/x"), { recursive: true });
    writeFileSync(join(dir, "node_modules/x/i.js"), "");
    mkdirSync(join(dir, ".liebstoeckel"), { recursive: true });
    writeFileSync(join(dir, ".liebstoeckel/sync.json"), "{}");
    writeFileSync(join(dir, "pic.png"), "");
    expect(listSourcePaths(dir)).toEqual(["a.mdx"]);
  });
});

describe("LiveMirror safety", () => {
  test("an oversized local file is left alone, not deleted from the document", () => {
    const { dir, doc, mirror, lines } = setup({ "data.json": "{}\n" });
    writeFileSync(join(dir, "data.json"), "x".repeat(600 * 1024));
    mirror.poll();
    expect(readTree(doc)).toEqual({ "data.json": "{}\n" });
    expect(lines.some((l) => l.includes("not synced"))).toBe(true);
  });

  test("when both changed the same lines, other remote hunks survive", () => {
    const { dir, doc, mirror } = setup({ "a.mdx": "1\n2\n3\n4\n5\n" });
    writeFileSync(join(dir, "a.mdx"), "1\nLOCAL\n3\n4\n5\n");
    const remote = new Y.Doc();
    Y.applyUpdate(remote, Y.encodeStateAsUpdate(doc));
    setFile(remote, "a.mdx", "1\nREMOTE\n3\n4\nFIVE\n");
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(remote, Y.encodeStateVector(doc)), "remote");
    mirror.poll();
    expect(read(dir, "a.mdx")).toBe("1\nLOCAL\n3\n4\nFIVE\n");
  });
});

describe("LiveMirror and stale saves", () => {
  /** Apply a remote edit to the mirror's document, as the sync service would. */
  const remoteEdit = (doc: Y.Doc, path: string, content: string) => {
    const remote = new Y.Doc();
    Y.applyUpdate(remote, Y.encodeStateAsUpdate(doc));
    setFile(remote, path, content);
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(remote, Y.encodeStateVector(doc)), "remote");
  };

  test("a save based on a read from before a remote edit keeps that remote edit", () => {
    const { dir, doc, mirror, lines } = setup({ "a.mdx": "1\n2\n3\n4\n5\n" });
    // A tool reads the file now ...
    const read0 = read(dir, "a.mdx");
    // ... a remote edit lands and the mirror writes it to disk ...
    remoteEdit(doc, "a.mdx", "1\n2\nTHREE\n4\n5\n");
    expect(read(dir, "a.mdx")).toBe("1\n2\nTHREE\n4\n5\n");
    // ... and the tool writes back its old copy with its own change.
    writeFileSync(join(dir, "a.mdx"), read0.replace("1\n", "ONE\n"));
    mirror.poll();
    expect(readTree(doc)["a.mdx"]).toBe("ONE\n2\nTHREE\n4\n5\n");
    expect(read(dir, "a.mdx")).toBe("ONE\n2\nTHREE\n4\n5\n");
    expect(lines.some((l) => l.includes("stale save"))).toBe(true);
  });

  test("a stale save that meets a newer remote edit keeps both remote edits", () => {
    const { dir, doc } = setup({ "a.mdx": "1\n2\n3\n4\n5\n" });
    const read0 = read(dir, "a.mdx");
    remoteEdit(doc, "a.mdx", "1\n2\nTHREE\n4\n5\n");
    writeFileSync(join(dir, "a.mdx"), read0.replace("1\n", "ONE\n"));
    // Before the next poll, another remote edit arrives: the mirror reconciles now.
    remoteEdit(doc, "a.mdx", "1\n2\nTHREE\n4\nFIVE\n");
    expect(readTree(doc)["a.mdx"]).toBe("ONE\n2\nTHREE\n4\nFIVE\n");
    expect(read(dir, "a.mdx")).toBe("ONE\n2\nTHREE\n4\nFIVE\n");
  });

  test("a save from a fresh read still wins on the lines it changed", () => {
    const { dir, doc, mirror } = setup({ "a.mdx": "1\n2\n3\n4\n5\n" });
    remoteEdit(doc, "a.mdx", "1\n2\nTHREE\n4\n5\n");
    // The tool reads after the remote edit and changes that same line on purpose.
    writeFileSync(join(dir, "a.mdx"), read(dir, "a.mdx").replace("THREE\n", "three, mine\n"));
    mirror.poll();
    expect(readTree(doc)["a.mdx"]).toBe("1\n2\nthree, mine\n4\n5\n");
  });

  test("undoing your own saved edit is sent, not taken for a stale save", () => {
    const { dir, doc, mirror } = setup({ "a.mdx": "1\n2\n3\n" });
    writeFileSync(join(dir, "a.mdx"), "1\nMINE\n3\n");
    mirror.poll();
    expect(readTree(doc)["a.mdx"]).toBe("1\nMINE\n3\n");
    writeFileSync(join(dir, "a.mdx"), "1\n2\n3\n"); // undo, save
    mirror.poll();
    expect(readTree(doc)["a.mdx"]).toBe("1\n2\n3\n");
  });

  test("a save of an older version with no other change keeps every remote edit", () => {
    const { dir, doc, mirror } = setup({ "a.mdx": "1\n2\n3\n" });
    const read0 = read(dir, "a.mdx");
    remoteEdit(doc, "a.mdx", "1\nTWO\n3\n");
    writeFileSync(join(dir, "a.mdx"), read0); // e.g. an editor saving an unchanged stale buffer
    mirror.poll();
    expect(readTree(doc)["a.mdx"]).toBe("1\nTWO\n3\n");
    expect(read(dir, "a.mdx")).toBe("1\nTWO\n3\n");
  });
});

describe("LiveMirror with pictures", () => {
  const { createHash } = require("node:crypto") as typeof import("node:crypto");
  const hashOf = (b: Uint8Array) => createHash("sha256").update(b).digest("base64url").slice(0, 22);
  const bytes = (s: string) => new TextEncoder().encode(s);

  /** A mirror whose pictures move through an in-memory store standing in for the sync service. */
  function withImages(refuse: (path: string) => string | null = () => null) {
    const dir = mkdtempSync(join(tmpdir(), "live-mirror-img-"));
    dirs.push(dir);
    const doc = new Y.Doc();
    const client = { doc, awareness: new Awareness(doc) } as unknown as SyncClient;
    const store = new Map<string, Uint8Array>();
    const uploads: string[] = [];
    const lines: string[] = [];
    const record = (b: Uint8Array) => ({ hash: hashOf(b), type: "image/png" as const, bytes: b.length, width: 10, height: 10, added: { by: "dev@x.io", via: "import" as const, at: 1 } });
    const mirror = new LiveMirror({
      dir,
      client,
      pollMs: 60_000,
      log: (l) => lines.push(l),
      images: {
        localHash: (p) => (existsSync(join(dir, p)) ? hashOf(new Uint8Array(readFileSync(join(dir, p)))) : null),
        async upload(p) {
          const why = refuse(p);
          if (why) return { ok: false, error: why };
          const b = new Uint8Array(readFileSync(join(dir, p)));
          uploads.push(p);
          store.set(hashOf(b), b);
          return { ok: true, record: record(b) };
        },
        async write(p, h) {
          mkdirSync(join(dir, p, ".."), { recursive: true });
          writeFileSync(join(dir, p), store.get(h)!);
        },
        remove: (p) => rmSync(join(dir, p), { force: true }),
      },
    });
    mirrors.push(mirror);
    const remote = (change: (assets: Y.Map<unknown>) => void) => {
      const r = new Y.Doc();
      Y.applyUpdate(r, Y.encodeStateAsUpdate(doc));
      change(r.getMap("assets"));
      Y.applyUpdate(doc, Y.encodeStateAsUpdate(r, Y.encodeStateVector(doc)), "remote");
    };
    return { dir, doc, mirror, store, uploads, lines, record, remote };
  }

  test("a picture added in the folder goes up and is named; one named remotely comes down; deletes travel both ways", async () => {
    const { dir, doc, mirror, store, uploads, lines, record, remote } = withImages();
    mirror.start();
    mkdirSync(join(dir, "assets"));
    const a = bytes("png a");
    writeFileSync(join(dir, "assets/a.png"), a);
    mirror.poll();
    await mirror.settled();
    expect(uploads).toEqual(["assets/a.png"]);
    expect((doc.getMap("assets").get("assets/a.png") as { hash: string }).hash).toBe(hashOf(a));
    // Its own write is not sent again.
    mirror.poll();
    await mirror.settled();
    expect(uploads).toEqual(["assets/a.png"]);

    // Remote: a new picture and a replaced one reach the folder.
    const b = bytes("png b");
    const a2 = bytes("png a, again");
    store.set(hashOf(b), b);
    store.set(hashOf(a2), a2);
    remote((m) => {
      m.set("assets/b.png", record(b));
      m.set("assets/a.png", record(a2));
    });
    await mirror.settled();
    expect(new Uint8Array(readFileSync(join(dir, "assets/b.png")))).toEqual(b);
    expect(new Uint8Array(readFileSync(join(dir, "assets/a.png")))).toEqual(a2);
    expect(lines.some((l) => l === "assets/b.png (picture) changed remotely")).toBe(true);
    mirror.poll();
    await mirror.settled();
    expect(uploads).toEqual(["assets/a.png"]);

    // Deleted in the folder: gone from the document. Deleted remotely: gone from the folder.
    rmSync(join(dir, "assets/a.png"));
    mirror.poll();
    await mirror.settled();
    expect(doc.getMap("assets").has("assets/a.png")).toBe(false);
    remote((m) => m.delete("assets/b.png"));
    await mirror.settled();
    expect(existsSync(join(dir, "assets/b.png"))).toBe(false);
  });

  test("both changed one picture: the folder's wins; a refused picture is said once and stays local", async () => {
    const { dir, doc, mirror, store, uploads, lines, record, remote } = withImages((p) => (p.endsWith(".gif") ? "a GIF is not carried to a cloud deck" : null));
    mkdirSync(join(dir, "assets"));
    const base = bytes("base");
    store.set(hashOf(base), base);
    writeFileSync(join(dir, "assets/p.png"), base);
    doc.getMap("assets").set("assets/p.png", record(base));
    mirror.start();
    await mirror.settled();
    expect(uploads).toEqual([]);
    const theirs = bytes("theirs");
    store.set(hashOf(theirs), theirs);
    const mine = bytes("mine");
    writeFileSync(join(dir, "assets/p.png"), mine);
    remote((m) => m.set("assets/p.png", record(theirs)));
    mirror.poll();
    await mirror.settled();
    expect((doc.getMap("assets").get("assets/p.png") as { hash: string }).hash).toBe(hashOf(mine));
    expect(new Uint8Array(readFileSync(join(dir, "assets/p.png")))).toEqual(mine);

    writeFileSync(join(dir, "assets/spin.gif"), bytes("GIF89a"));
    mirror.poll();
    await mirror.settled();
    writeFileSync(join(dir, "assets/spin.gif"), bytes("GIF89a"));
    mirror.poll();
    await mirror.settled();
    expect(lines.filter((l) => l.startsWith("assets/spin.gif: not synced")).length).toBe(1);
    expect(doc.getMap("assets").has("assets/spin.gif")).toBe(false);
    expect(existsSync(join(dir, "assets/spin.gif"))).toBe(true);
  });
});

describe("LiveMirror start", () => {
  /** A folder holding what a pull wrote, and a document that moved after the pull. */
  function pulledThenMoved(pulled: Record<string, string>, moved: Record<string, string>) {
    const dir = mkdtempSync(join(tmpdir(), "live-mirror-start-"));
    dirs.push(dir);
    for (const [path, content] of Object.entries(pulled)) {
      mkdirSync(join(dir, path, ".."), { recursive: true });
      writeFileSync(join(dir, path), content);
    }
    const doc = new Y.Doc();
    applyTree(doc, moved);
    const client = { doc, awareness: new Awareness(doc) } as unknown as SyncClient;
    const mirror = new LiveMirror({ dir, client, pollMs: 60_000 });
    mirrors.push(mirror);
    return { dir, doc, mirror };
  }

  test("edits made in the deck between the pull and the start are kept, not reverted", () => {
    // Someone typed a line and added a slide while this folder installed and connected.
    const pulled = { "slides/a.mdx": "# A\n", "slides/old.mdx": "old\n" };
    const { dir, doc, mirror } = pulledThenMoved(pulled, { "slides/a.mdx": "# A\n\ntheir line\n", "slides/b.mdx": "# B\n" });
    mirror.start({ files: pulled });
    expect(readTree(doc)).toEqual({ "slides/a.mdx": "# A\n\ntheir line\n", "slides/b.mdx": "# B\n" });
    expect(read(dir, "slides/a.mdx")).toBe("# A\n\ntheir line\n");
    expect(read(dir, "slides/b.mdx")).toBe("# B\n");
    // A slide they deleted meanwhile goes from the folder too.
    expect(existsSync(join(dir, "slides/old.mdx"))).toBe(false);
  });

  test("a local edit made in the same window is merged with theirs", () => {
    const pulled = { "a.mdx": "1\n2\n3\n4\n5\n" };
    const { dir, doc, mirror } = pulledThenMoved(pulled, { "a.mdx": "1\n2\n3\n4\nFIVE\n" });
    writeFileSync(join(dir, "a.mdx"), "ONE\n2\n3\n4\n5\n");
    mirror.start({ files: pulled });
    expect(read(dir, "a.mdx")).toBe("ONE\n2\n3\n4\nFIVE\n");
    expect(readTree(doc)["a.mdx"]).toBe("ONE\n2\n3\n4\nFIVE\n");
  });
});

describe("LiveMirror and symlinks", () => {
  test("never reads, writes or deletes through a link that leaves the deck", () => {
    const outside = mkdtempSync(join(tmpdir(), "live-mirror-outside-"));
    dirs.push(outside);
    writeFileSync(join(outside, "secret.ts"), "export const key = 1;\n");
    writeFileSync(join(outside, "keep.ts"), "keep\n");
    const { dir, doc, mirror, lines } = setup({ "a.mdx": "a\n" });
    symlinkSync(outside, join(dir, "shared"));
    symlinkSync(join(outside, "keep.ts"), join(dir, "linked.ts"));

    // A collaborator adds a file under the link, and names the files behind it.
    const remote = new Y.Doc();
    Y.applyUpdate(remote, Y.encodeStateAsUpdate(doc));
    setFile(remote, "shared/x.ts", "planted\n");
    setFile(remote, "shared/secret.ts", "export const key = 2;\n");
    setFile(remote, "linked.ts", "overwritten\n");
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(remote, Y.encodeStateVector(doc)), "remote");
    expect(existsSync(join(outside, "x.ts"))).toBe(false);
    expect(readFileSync(join(outside, "secret.ts"), "utf8")).toBe("export const key = 1;\n");
    expect(readFileSync(join(outside, "keep.ts"), "utf8")).toBe("keep\n");
    // Nothing behind the links reached the document either.
    mirror.poll();
    expect(readTree(doc)["shared/secret.ts"]).toBe("export const key = 2;\n");
    expect(readTree(doc)["linked.ts"]).toBe("overwritten\n");

    // Deleting them in the deck deletes nothing behind the links.
    const again = new Y.Doc();
    Y.applyUpdate(again, Y.encodeStateAsUpdate(doc));
    again.getMap("files").delete("shared/secret.ts");
    again.getMap("files").delete("linked.ts");
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(again, Y.encodeStateVector(doc)), "remote");
    expect(existsSync(join(outside, "secret.ts"))).toBe(true);
    expect(existsSync(join(outside, "keep.ts"))).toBe(true);

    // Said once per path, and the deck's own files still sync.
    expect(lines.filter((l) => l.startsWith("shared/x.ts: not synced (the path goes through a symlink"))).toHaveLength(1);
    // Another size, so the change shows even within one mtime tick.
    writeFileSync(join(dir, "a.mdx"), "A, changed\n");
    mirror.poll();
    expect(readTree(doc)["a.mdx"]).toBe("A, changed\n");
  });

  test("never writes, deletes or uploads a picture through a linked folder", async () => {
    const src = await import("@liebstoeckel/cli/source");
    const { deckFilePath } = await import("./source-files.ts");
    const outside = mkdtempSync(join(tmpdir(), "live-mirror-outside-img-"));
    dirs.push(outside);
    const kept = new TextEncoder().encode("png kept");
    writeFileSync(join(outside, "logo.png"), kept);
    const dir = mkdtempSync(join(tmpdir(), "live-mirror-img-link-"));
    dirs.push(dir);
    symlinkSync(outside, join(dir, "assets"));
    const doc = new Y.Doc();
    const client = { doc, awareness: new Awareness(doc) } as unknown as SyncClient;
    const store = new Map<string, Uint8Array>();
    const uploads: string[] = [];
    const lines: string[] = [];
    // The same calls `dev --live` makes, with the sync service as an in-memory store.
    const mirror = new LiveMirror({
      dir,
      client,
      pollMs: 60_000,
      log: (l) => lines.push(l),
      images: {
        localHash: (p) => src.localImageHash(dir, p),
        async upload(p) {
          const b = new Uint8Array(readFileSync(deckFilePath(dir, p, true)));
          uploads.push(p);
          return { ok: true, record: record(b) };
        },
        async write(p, h) {
          src.writeDeckImage(dir, p, store.get(h)!, h);
        },
        remove: (p) => src.removeDeckImage(dir, p),
      },
    });
    mirrors.push(mirror);
    const record = (b: Uint8Array) => ({ hash: src.imageHash(b), type: "image/png" as const, bytes: b.length, width: 10, height: 10, added: { by: "dev@x.io", via: "import" as const, at: 1 } });
    const remote = (change: (assets: Y.Map<unknown>) => void) => {
      const r = new Y.Doc();
      Y.applyUpdate(r, Y.encodeStateAsUpdate(doc));
      change(r.getMap("assets"));
      Y.applyUpdate(doc, Y.encodeStateAsUpdate(r, Y.encodeStateVector(doc)), "remote");
    };
    mirror.start();
    mirror.poll();
    await mirror.settled();

    // The document names a new picture and a new version of the one behind the link.
    const planted = new TextEncoder().encode("png planted");
    const replaced = new TextEncoder().encode("png replaced");
    store.set(src.imageHash(planted), planted);
    store.set(src.imageHash(replaced), replaced);
    remote((m) => {
      m.set("assets/new.png", record(planted));
      m.set("assets/logo.png", record(replaced));
    });
    await mirror.settled();
    expect(existsSync(join(outside, "new.png"))).toBe(false);
    expect(new Uint8Array(readFileSync(join(outside, "logo.png")))).toEqual(kept);

    // Then deletes them: the file behind the link stays.
    remote((m) => {
      m.delete("assets/new.png");
      m.delete("assets/logo.png");
    });
    await mirror.settled();
    expect(new Uint8Array(readFileSync(join(outside, "logo.png")))).toEqual(kept);

    // A picture changed behind the link is not sent up either.
    writeFileSync(join(outside, "logo.png"), new TextEncoder().encode("png changed"));
    mirror.poll();
    await mirror.settled();
    expect(uploads).toEqual([]);
    expect(doc.getMap("assets").has("assets/logo.png")).toBe(false);
    expect(lines.some((l) => l.startsWith("assets/new.png (picture): not synced (the path goes through a symlink"))).toBe(true);
  });

  test("a folder replaced by a link while a picture downloads is not written through", async () => {
    const src = await import("@liebstoeckel/cli/source");
    const outside = mkdtempSync(join(tmpdir(), "live-mirror-outside-img-"));
    dirs.push(outside);
    const dir = mkdtempSync(join(tmpdir(), "live-mirror-img-race-"));
    dirs.push(dir);
    mkdirSync(join(dir, "assets"));
    const doc = new Y.Doc();
    const client = { doc, awareness: new Awareness(doc) } as unknown as SyncClient;
    const lines: string[] = [];
    const picture = new TextEncoder().encode("png slow");
    const mirror = new LiveMirror({
      dir,
      client,
      pollMs: 60_000,
      log: (l) => lines.push(l),
      images: {
        localHash: (p) => src.localImageHash(dir, p),
        async upload() {
          return { ok: false, error: "not expected" };
        },
        async write(p, h) {
          // The download, during which the folder becomes a link out of the deck.
          const bytes = await Promise.resolve().then(() => {
            rmSync(join(dir, "assets"), { recursive: true });
            symlinkSync(outside, join(dir, "assets"));
            return picture;
          });
          src.writeDeckImage(dir, p, bytes, h);
        },
        remove: (p) => src.removeDeckImage(dir, p),
      },
    });
    mirrors.push(mirror);
    mirror.start();
    const r = new Y.Doc();
    Y.applyUpdate(r, Y.encodeStateAsUpdate(doc));
    r.getMap("assets").set("assets/slow.png", { hash: src.imageHash(picture), type: "image/png", bytes: picture.length, width: 10, height: 10, added: { by: "dev@x.io", via: "import", at: 1 } });
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(r, Y.encodeStateVector(doc)), "remote");
    await mirror.settled();
    expect(existsSync(join(outside, "slow.png"))).toBe(false);
    expect(lines.some((l) => l.startsWith("assets/slow.png: not synced (refusing to write through a symlink"))).toBe(true);
  });
});
