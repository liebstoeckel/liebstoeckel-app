import { describe, expect, test } from "bun:test";
import { openZip, safePartName, writeZip, ZIP_LIMITS, ZipError } from "./zip";

const enc = new TextEncoder();
const zipOf = (files: Record<string, string | Uint8Array>, store = false) => writeZip(Object.entries(files).map(([name, d]) => ({ name, data: typeof d === "string" ? enc.encode(d) : d, store })));
const small = { ...ZIP_LIMITS, part: 1 << 20, total: 4 << 20 };

/** The offsets of each central directory record's fields, to forge headers. */
function central(z: Uint8Array): number[] {
  const v = new DataView(z.buffer, z.byteOffset);
  const out: number[] = [];
  for (let i = 0; i + 4 <= z.length; i++) if (v.getUint32(i, true) === 0x02014b50) out.push(i);
  return out;
}

describe("the zip writer", () => {
  test("writes what the reader reads, deflated and stored", () => {
    for (const store of [false, true]) {
      const z = openZip(zipOf({ "a.xml": "<a/>", "b/c.bin": new Uint8Array([1, 2, 3]) }, store));
      expect(z.names).toEqual(["a.xml", "b/c.bin"]);
      expect(new TextDecoder().decode(z.read("a.xml"))).toBe("<a/>");
      expect([...z.read("b/c.bin")]).toEqual([1, 2, 3]);
    }
  });

  test("the same entries write the same bytes", () => {
    expect(zipOf({ a: "x" })).toEqual(zipOf({ a: "x" }));
  });
});

describe("the zip reader refuses hostile files", () => {
  test("a part that inflates past its limit (a zip bomb), while inflating", () => {
    const z = zipOf({ "bomb.xml": new Uint8Array(3 << 20) });
    expect(z.length).toBeLessThan(10_000);
    expect(() => openZip(z, small).read("bomb.xml")).toThrow(/limit/);
  });

  test("a part that inflates far beyond its size", () => {
    const z = zipOf({ "ratio.xml": new Uint8Array(2 << 20) });
    expect(() => openZip(z, { ...ZIP_LIMITS }).read("ratio.xml")).toThrow(/times its size/);
  });

  test("parts that add up past the total", () => {
    const parts: Record<string, Uint8Array> = {};
    for (let i = 0; i < 6; i++) parts[`p${i}.bin`] = crypto.getRandomValues(new Uint8Array(900_000));
    const z = openZip(zipOf(parts, true), small);
    expect(() => z.names.forEach((n) => z.read(n))).toThrow(/add up|limit/);
  });

  test("too many entries, before reading any", () => {
    const parts: Record<string, string> = {};
    for (let i = 0; i < 30; i++) parts[`p${i}`] = "x";
    expect(() => openZip(zipOf(parts), { ...ZIP_LIMITS, entries: 20 })).toThrow(/too many entries/);
  });

  test("names that could leave the folder", () => {
    for (const name of ["../evil.xml", "/abs.xml", "a/../../b", "a\\b.xml", "C:/x.xml", "a//b"]) expect(() => openZip(zipOf({ [name]: "x" }))).toThrow(ZipError);
    expect(safePartName("ppt/slides/slide1.xml")).toBe(true);
  });

  test("two entries whose names differ only in case", () => {
    expect(() => openZip(zipOf({ "a.xml": "1", "A.xml": "2" }))).toThrow(/two entries/);
  });

  test("a size or checksum that does not match the header", () => {
    const z = zipOf({ "a.xml": "hello world" });
    const c = central(z)[0]!;
    const bad = z.slice();
    new DataView(bad.buffer).setUint32(c + 24, 5, true);
    expect(() => openZip(bad).read("a.xml")).toThrow(/size|limit/);
    const crc = z.slice();
    new DataView(crc.buffer).setUint32(c + 16, 0, true);
    expect(() => openZip(crc).read("a.xml")).toThrow(/checksum/);
  });

  test("encrypted entries and other compression methods", () => {
    const z = zipOf({ "a.xml": "x" });
    const c = central(z)[0]!;
    const enc1 = z.slice();
    new DataView(enc1.buffer).setUint16(c + 8, 0x0801, true);
    expect(() => openZip(enc1)).toThrow(/encrypted/);
    const m = z.slice();
    new DataView(m.buffer).setUint16(c + 10, 12, true);
    expect(() => openZip(m)).toThrow(/method/);
  });

  test("not a zip at all", () => {
    expect(() => openZip(enc.encode("plain text, no zip"))).toThrow(/not a zip/);
  });
});
