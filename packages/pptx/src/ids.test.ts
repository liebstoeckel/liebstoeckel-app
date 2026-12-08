import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { carriedXmlPath, itemId, matchItems, matchSlides, parseShapeName, parseSlideName, restoreCarried, sha256, shapeName, slideId, slideIdOfFile, slideName, under } from "./ids";

describe("id carriers", () => {
  test("names carry slide and item ids", () => {
    expect(slideName("03-bullets")).toBe("lst:03-bullets");
    expect(parseSlideName("lst:03-bullets")).toBe("03-bullets");
    expect(shapeName("03-bullets", "bullets.2.detail")).toBe("lst:03-bullets/bullets.2.detail");
    expect(parseShapeName("lst:03-bullets/bullets.2.detail")).toEqual({ slide: "03-bullets", item: "bullets.2.detail" });
    expect(parseShapeName("lst:s1/layer.logo")).toEqual({ slide: "s1", item: "layer.logo" });
  });

  test("ids are read through a fixed character set", () => {
    for (const bad of ["", "../x", "a/b", "a\\b", ".hidden", "a b", "x".repeat(65), "é"]) expect(slideId(bad)).toBeNull();
    for (const bad of ["", "..", "a..b", ".a", "a.", "a/b", "a\\b", "x".repeat(97)]) expect(itemId(bad)).toBeNull();
    expect(parseShapeName("lst:../../etc/passwd")).toBeNull();
    expect(parseShapeName("lst:s1/../../x")).toBeNull();
    expect(parseShapeName("Title 1")).toBeNull();
    expect(parseSlideName("lst:a/b")).toBeNull();
  });

  test("a slide's id is its file's stem", () => {
    expect(slideIdOfFile("slides/03-bullets.tsx")).toBe("03-bullets");
    expect(slideIdOfFile("slides\\07 layer.mdx")).toBe("07-layer");
    expect(slideIdOfFile("slides/.tsx")).toBeNull();
  });
});

describe("matching", () => {
  test("carriers that agree win; one carrier alone suffices; none is new", () => {
    expect(matchSlides([{ tag: "a", name: "a", manifest: "a" }, { name: "b" }, { manifest: "c" }, {}])).toEqual([
      { id: "a", via: "tag" },
      { id: "b", via: "name" },
      { id: "c", via: "manifest" },
      { id: null, via: null },
    ]);
  });

  test("disagreeing carriers: tag, then name, then manifest, and the conflict is named", () => {
    expect(matchSlides([{ tag: "a", name: "b", manifest: "c" }])).toEqual([{ id: "a", via: "tag", conflict: { name: "b", manifest: "c" } }]);
    expect(matchSlides([{ name: "b", manifest: "c" }])).toEqual([{ id: "b", via: "name", conflict: { manifest: "c" } }]);
  });

  test("a copied slide: the first in document order keeps the id, the copy is new", () => {
    const m = matchSlides([{ tag: "a", name: "a" }, { tag: "b" }, { tag: "a", name: "a" }]);
    expect(m[0]).toEqual({ id: "a", via: "tag" });
    expect(m[2]).toEqual({ id: null, via: null, duplicate: "a" });
  });

  test("malformed or unknown ids count as missing", () => {
    expect(matchSlides([{ tag: "../x", name: "ok" }])).toEqual([{ id: "ok", via: "name" }]);
    expect(matchSlides([{ tag: "gone", name: "kept" }], { known: new Set(["kept"]) })).toEqual([{ id: "kept", via: "name" }]);
  });

  test("items: a shape name counts on its own slide; one naming another slide is a copy", () => {
    const m = matchItems("s2", [
      { name: "title", nameSlide: "s2", manifest: "title" },
      { name: "title", nameSlide: "s1" },
      { manifest: "layer.a" },
      { name: "layer.b", nameSlide: "s2", manifest: "layer.c" },
      { name: "title", nameSlide: "s2" },
      {},
    ]);
    expect(m).toEqual([
      { id: "title", via: "name" },
      { id: null, via: null, copiedFrom: "s1" },
      { id: "layer.a", via: "manifest" },
      { id: "layer.b", via: "name", conflict: { manifest: "layer.c" } },
      { id: null, via: null, duplicate: "title" },
      { id: null, via: null },
    ]);
  });

  test("items on a new slide are new", () => {
    expect(matchItems(null, [{ name: "title", nameSlide: "s1" }])[0]!.id).toBeNull();
  });
});

describe("carried sources and paths", () => {
  const entry = { deck: "d", slide: "05-custom", sha256: sha256("source") };

  test("a carried source comes back only into its deck, with the file unchanged", () => {
    expect(restoreCarried(entry, { deck: "d", fileHash: () => sha256("source") })).toBe("keep");
    expect(restoreCarried(entry, { deck: "other", fileHash: () => sha256("source") })).toBe("picture");
    expect(restoreCarried(entry, { deck: "d", fileHash: () => sha256("changed") })).toBe("picture");
    expect(restoreCarried(entry, { deck: "d", fileHash: () => null })).toBe("picture");
    expect(restoreCarried({ ...entry, slide: "../x" }, { deck: "d", fileHash: () => sha256("source") })).toBe("picture");
    expect(restoreCarried({ ...entry, sha256: "zz" }, { deck: "d", fileHash: () => "zz" })).toBe("picture");
  });

  test("a carried part's path is built from checked ids under the deck root", () => {
    const root = mkdtempSync(join(tmpdir(), "pptx-ids-"));
    expect(carriedXmlPath(root, "05-custom", "layer.n1")).toBe(join(root, ".liebstoeckel", "pptx", "05-custom", "layer.n1.xml"));
    expect(() => carriedXmlPath(root, "../x", "a")).toThrow();
    expect(() => carriedXmlPath(root, "s", "../../a")).toThrow();
    expect(() => under(root, "..", "x")).toThrow();
    expect(() => under(root, "/etc")).toThrow();
    expect(() => under(root, "a/b")).toThrow();
  });
});
