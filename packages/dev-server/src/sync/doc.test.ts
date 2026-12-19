import { describe, expect, test } from "bun:test";
import * as Y from "yjs";
import { applyTree, filesMap, readTree, setFile } from "./doc.ts";
import { isSyncPath, treeProblem } from "./sources.ts";

describe("live document", () => {
  test("applyTree adds, edits and removes files", () => {
    const doc = new Y.Doc();
    applyTree(doc, { "a.mdx": "one\ntwo\n", "b.mdx": "b\n" });
    applyTree(doc, { "a.mdx": "one\nTWO\n", "c.mdx": "c\n" });
    expect(readTree(doc)).toEqual({ "a.mdx": "one\nTWO\n", "c.mdx": "c\n" });
  });

  test("edits keep a relative position outside the change", () => {
    const doc = new Y.Doc();
    setFile(doc, "a.mdx", "alpha\nbeta\ngamma\n");
    const text = filesMap(doc).get("a.mdx")!;
    // A collaborator's cursor at the start of "gamma".
    const cursor = Y.createRelativePositionFromTypeIndex(text, 11);
    setFile(doc, "a.mdx", "ALPHA\nbeta\ngamma\n");
    const abs = Y.createAbsolutePositionFromRelativePosition(cursor, doc)!;
    expect(text.toString().slice(abs.index)).toBe("gamma\n");
  });

  test("two documents converge after exchanging updates", () => {
    const a = new Y.Doc();
    setFile(a, "s.mdx", "hello\nworld\n");
    const b = new Y.Doc();
    Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
    setFile(a, "s.mdx", "Hello\nworld\n");
    setFile(b, "s.mdx", "hello\nWorld\n");
    Y.applyUpdate(a, Y.encodeStateAsUpdate(b));
    Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
    expect(readTree(a)).toEqual({ "s.mdx": "Hello\nWorld\n" });
    expect(readTree(b)).toEqual(readTree(a));
  });
});

describe("source paths", () => {
  test("accepts normalized source paths", () => {
    expect(isSyncPath("slides/01-intro.tsx")).toBe(true);
    expect(isSyncPath("index.html")).toBe(true);
  });

  test("rejects escapes, skipped dirs and binaries", () => {
    for (const p of ["../x.ts", "/etc/passwd.txt", "a//b.ts", "./a.ts", "node_modules/x.js", ".git/config.txt", "a\\b.ts", "img.png", ".liebstoeckel/sync.json", "Makefile"]) {
      expect(isSyncPath(p)).toBe(false);
    }
  });

  test("treeProblem flags bad trees", () => {
    expect(treeProblem({ "a.mdx": "x" })).toBeNull();
    expect(treeProblem({ "../a.mdx": "x" })).toContain("not a source path");
  });
});

describe("docProblem", () => {
  test("accepts a clean deck and rejects bad entries", async () => {
    const { docProblem } = await import("./doc.ts");
    const ok = new Y.Doc();
    setFile(ok, "slides/a.mdx", "x");
    expect(docProblem(ok)).toBeNull();
    const badPath = new Y.Doc();
    setFile(badPath, "../x.mdx", "x");
    expect(docProblem(badPath)).toContain("not a source path");
    const notText = new Y.Doc();
    (notText.getMap("files") as Y.Map<unknown>).set("a.mdx", "plain string");
    expect(docProblem(notText)).toContain("not text");
    const extra = new Y.Doc();
    extra.getMap("other");
    expect(docProblem(extra)).toContain("unexpected shared type");
    // The server's record of what is published is a known part of the document.
    const published = new Y.Doc();
    setFile(published, "slides/a.mdx", "x");
    published.getMap("publish").set("published", { version: 1 });
    expect(docProblem(published)).toBeNull();
  });
});

describe("image manifest", () => {
  const record = (hash = "abcdefghijABCDEFGHIJ_-", bytes = 1000) => ({ hash, type: "image/webp" as const, bytes, width: 800, height: 600, added: { by: "a@x.test", via: "assistant" as const, at: 1 } });

  test("a document with images under assets is a deck", async () => {
    const { assetsMap, docProblem, readManifest } = await import("./doc.ts");
    const doc = new Y.Doc();
    setFile(doc, "slides/a.mdx", "import p from '../assets/p.webp'\n");
    assetsMap(doc).set("assets/p.webp", record());
    expect(docProblem(doc)).toBeNull();
    expect(readManifest(doc)).toEqual({ "assets/p.webp": record() });
  });

  test("refuses bad paths, malformed records, a clash with a file and the caps", async () => {
    const { assetsMap, docProblem, MAX_IMAGES } = await import("./doc.ts");
    const bad = (fill: (doc: Y.Doc) => void) => {
      const doc = new Y.Doc();
      setFile(doc, "slides/a.mdx", "x\n");
      fill(doc);
      return docProblem(doc);
    };
    expect(bad((d) => assetsMap(d).set("../p.webp", record()))).toContain("not an image path");
    expect(bad((d) => assetsMap(d).set("assets/p.tsx", record()))).toContain("not an image path");
    expect(bad((d) => assetsMap(d).set("node_modules/p.webp", record()))).toContain("not an image path");
    expect(bad((d) => assetsMap(d).set("assets/p.webp", { ...record(), hash: "short" }))).toContain("malformed hash");
    expect(bad((d) => assetsMap(d).set("assets/p.webp", { ...record(), type: "image/svg+xml" } as never))).toContain("unknown type");
    expect(bad((d) => assetsMap(d).set("assets/p.webp", { ...record(), extra: 1 } as never))).toContain("unknown fields");
    expect(bad((d) => assetsMap(d).set("assets/p.webp", { ...record(), added: { by: "x", via: "magic", at: 1 } } as never))).toContain("added");
    expect(bad((d) => assetsMap(d).set("assets/p.webp", new Y.Map() as never))).toContain("not an image record");
    expect(bad((d) => { for (let n = 0; n <= MAX_IMAGES; n++) assetsMap(d).set(`assets/p${n}.webp`, record()); })).toContain("too many images");
    expect(bad((d) => { for (let n = 0; n < 16; n++) assetsMap(d).set(`assets/p${n}.webp`, record(undefined, 1_400_000)); })).toContain("too large");
    expect(bad((d) => { d.getArray("assets"); })).toBe("assets is not a map");
  });

  test("an image may not shadow a text file's path, and other shared types stay refused", async () => {
    const { docProblem } = await import("./doc.ts");
    const doc = new Y.Doc();
    setFile(doc, "slides/a.mdx", "x\n");
    doc.getMap("binary").set("x", 1);
    expect(docProblem(doc)).toBe("unexpected shared type: binary");
  });

  test("applyManifest touches only what differs", async () => {
    const { applyManifest, assetsMap, readManifest } = await import("./doc.ts");
    const doc = new Y.Doc();
    applyManifest(doc, { "assets/a.webp": record(), "assets/b.webp": record("bbbbbbbbbbbbbbbbbbbbbb") });
    let changes = 0;
    assetsMap(doc).observe((e) => (changes += e.changes.keys.size));
    applyManifest(doc, { "assets/a.webp": record(), "assets/c.webp": record("cccccccccccccccccccccc") });
    expect(changes).toBe(2);
    expect(Object.keys(readManifest(doc)).sort()).toEqual(["assets/a.webp", "assets/c.webp"]);
  });

  test("image paths", async () => {
    const { isImagePath } = await import("./sources.ts");
    expect(isImagePath("assets/a.webp")).toBe(true);
    expect(isImagePath("assets/A.JPG")).toBe(true);
    expect(isImagePath("a.png")).toBe(true);
    for (const p of ["", "/a.png", "a/../b.png", "./a.png", "dist/a.png", "a.svg", "a.webp.ts", "a\\b.png", "assets/"]) expect(isImagePath(p)).toBe(false);
  });
});
