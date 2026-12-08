import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { keptFiles, restoreKept } from "./carried";
import { pxToEmu } from "./emu";
import { sha256 } from "./ids";
import type { Picture, SlideModel } from "./model";
import { placePicture } from "./source/pictures";

const root = mkdtempSync(join(tmpdir(), "lst-carried-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

/** A PNG header of the given size: enough for the picture's proportions and its digest. */
function png(w: number, h: number): Picture {
  const d = new Uint8Array(24);
  d.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  new DataView(d.buffer).setUint32(16, w);
  new DataView(d.buffer).setUint32(20, h);
  return { contentType: "image/png", data: d };
}

describe("a carried element's stand-in", () => {
  const xml = '<p:grpSp><p:nvGrpSpPr><p:cNvPr id="4" name="Group 3"/></p:nvGrpSpPr></p:grpSp>';
  const box = { x: 725.2381, y: 396.9762, w: 312, h: 24 };
  const deck = (pic: Picture) => {
    const dir = mkdtempSync(join(root, "deck-"));
    const files = keptFiles("06-groups", "layer.n2", { xml, rels: [] }, { why: "a group", frame: { x: 5383893, y: 3781198, w: 2971800, h: 228600 }, stand: { kind: "image", ...box, picture: sha256(pic.data) } });
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      writeFileSync(join(dir, path), text);
    }
    return dir;
  };
  const slide = (pic: Picture, frame: { x: number; y: number; w: number; h: number }): SlideModel => ({ id: "06-groups", layout: null, parts: [], items: [{ kind: "picture", id: "layer.n2", frame, picture: pic, alt: "a group" }], hidden: false, notes: "" });
  const emu = { x: pxToEmu(box.x), y: pxToEmu(box.y), w: pxToEmu(box.w), h: pxToEmu(box.h) };

  test("drawn whole inside its box, with other proportions than the box, still puts the element back", () => {
    // The drawing is a little taller than the box, so it fills less than the box's width.
    const pic = png(1300, 104);
    const contained = placePicture(pic, emu, "contain").frame;
    expect(contained).not.toEqual(emu);
    const back = restoreKept(deck(pic), slide(pic, contained)).items[0]!;
    expect(back.kind).toBe("carried");
    expect(back.kind === "carried" && back.part?.xml).toBe(xml);
  });

  test("moved, or with another picture, it is what the slide shows now", () => {
    const pic = png(1300, 104);
    const contained = placePicture(pic, emu, "contain").frame;
    expect(restoreKept(deck(pic), slide(pic, { ...contained, x: contained.x + 9525 })).items[0]!.kind).toBe("picture");
    const other = png(1300, 105);
    expect(restoreKept(deck(pic), slide(other, placePicture(other, emu, "contain").frame)).items[0]!.kind).toBe("picture");
  });
});
