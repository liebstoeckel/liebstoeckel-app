// A package being written: its parts, their relationships and the content types, written
// out as a zip. Relationship ids count per part (`rId1`, `rId2`, ...).

import { esc, XML_HEAD } from "../xml";
import { CT, relativeTarget, relsPartOf } from "../opc";
import { writeZip, type ZipEntry } from "../zip";

interface Rel {
  id: string;
  type: string;
  target: string;
  external: boolean;
}

interface Part {
  contentType: string;
  data: string | Uint8Array;
  rels: Rel[];
}

/** Extensions written as defaults instead of one override per part. */
const DEFAULTS: Record<string, string> = { rels: CT.rels, xml: CT.xml, png: CT.png, jpeg: CT.jpeg, gif: CT.gif, xlsx: CT.xlsx };
const STORED = new Set(["png", "jpeg", "gif", "xlsx"]);
const enc = new TextEncoder();

export class PackageWriter {
  readonly parts = new Map<string, Part>();
  private readonly order: string[] = [];

  /** Add a part; its name must be new. */
  add(name: string, contentType: string, data: string | Uint8Array): string {
    if (this.parts.has(name)) throw new Error(`two parts named ${name}`);
    this.parts.set(name, { contentType, data, rels: [] });
    this.order.push(name);
    return name;
  }

  /** A free part name `<folder>/<base><n>.<ext>`, counting from 1. */
  freeName(folder: string, base: string, ext: string): string {
    for (let n = 1; ; n++) {
      const name = `${folder}/${base}${n}.${ext}`;
      if (!this.has(name)) return name;
    }
  }

  has(name: string): boolean {
    const lower = name.toLowerCase();
    for (const k of this.parts.keys()) if (k.toLowerCase() === lower) return true;
    return false;
  }

  /** Relate `from` (a part, or "" for the package) to a part or an outside address; the
   *  relationship's id. */
  relate(from: string, type: string, target: string, external = false): string {
    const rels = from === "" ? this.packageRels : this.parts.get(from)?.rels;
    if (!rels) throw new Error(`no part ${from}`);
    const id = `rId${rels.length + 1}`;
    rels.push({ id, type, target, external });
    return id;
  }

  /** Relate with a given id (a carried part keeps the ids its own XML uses). */
  relateAs(from: string, id: string, type: string, target: string, external = false): void {
    const rels = this.parts.get(from)?.rels;
    if (!rels) throw new Error(`no part ${from}`);
    if (rels.some((r) => r.id === id)) throw new Error(`two relationships ${id} on ${from}`);
    rels.push({ id, type, target, external });
  }

  private readonly packageRels: Rel[] = [];

  /** The whole package as a zip, content types first. */
  toZip(): Uint8Array {
    const defaults = new Map<string, string>();
    const overrides: string[] = [];
    for (const [ext, ct] of Object.entries(DEFAULTS)) if (ext === "rels" || ext === "xml") defaults.set(ext, ct);
    for (const name of this.order) {
      const p = this.parts.get(name)!;
      const ext = name.slice(name.lastIndexOf(".") + 1).toLowerCase();
      if (DEFAULTS[ext] === p.contentType) defaults.set(ext, p.contentType);
      else overrides.push(`<Override PartName="/${esc(name)}" ContentType="${esc(p.contentType)}"/>`);
    }
    const types =
      `${XML_HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
      [...defaults].map(([e, c]) => `<Default Extension="${e}" ContentType="${esc(c)}"/>`).join("") +
      overrides.join("") +
      "</Types>";
    const entries: ZipEntry[] = [{ name: "[Content_Types].xml", data: enc.encode(types) }];
    entries.push({ name: "_rels/.rels", data: enc.encode(relsXml("", this.packageRels)) });
    for (const name of this.order) {
      const p = this.parts.get(name)!;
      const ext = name.slice(name.lastIndexOf(".") + 1).toLowerCase();
      entries.push({ name, data: typeof p.data === "string" ? enc.encode(p.data) : p.data, store: STORED.has(ext) });
      if (p.rels.length) entries.push({ name: relsPartOf(name), data: enc.encode(relsXml(name, p.rels)) });
    }
    return writeZip(entries);
  }
}

function relsXml(from: string, rels: readonly Rel[]): string {
  return (
    `${XML_HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    rels
      .map((r) => `<Relationship Id="${r.id}" Type="${esc(r.type)}" Target="${esc(r.external ? r.target : relativeTarget(from, r.target))}"${r.external ? ' TargetMode="External"' : ""}/>`)
      .join("") +
    "</Relationships>"
  );
}
