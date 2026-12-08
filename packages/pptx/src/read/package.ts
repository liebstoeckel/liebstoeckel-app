// A package opened for reading, with every rule a hostile file meets: the zip's limits (see
// zip.ts), XML without document type declarations (see xml.ts), content types that refuse
// macros and ActiveX, relationship targets normalised to part names that stay inside the
// package, and outside targets (`TargetMode="External"`) recorded, never followed. A link
// read from a file is kept only when it is a web or mail address.

import { openZip, ZIP_LIMITS, ZipError, type ZipLimits } from "../zip";
import { attr, kids, parseXml, XmlError, type XmlEl } from "../xml";
import { refusedContentType, relsPartOf, resolveTarget } from "../opc";

/** Why a file was not read, in words. */
export class PptxError extends Error {}

export interface Rel {
  id: string;
  type: string;
  /** The part it points at (null: outside the package, or a target refused). */
  part: string | null;
  /** An outside address, as written; never fetched. */
  external: string | null;
}

export interface PackageReader {
  /** Part names, as the zip holds them. */
  readonly names: readonly string[];
  has(part: string): boolean;
  contentType(part: string): string | null;
  bytes(part: string): Uint8Array;
  text(part: string): string;
  /** A part parsed as XML, with its source (kept for carrying an element back as it was). */
  xml(part: string): { root: XmlEl; src: string };
  rels(part: string): Rel[];
  /** The package's own relationships. */
  rootRels(): Rel[];
}

/** The most bytes one XML part may hold. */
export const XML_PART_MAX = 64 * 2 ** 20;

const dec = new TextDecoder("utf-8", { fatal: false });

/** A link a reader keeps: http, https and mailto only. */
export function safeHref(v: unknown): string | null {
  if (typeof v !== "string" || v.length > 2000) return null;
  return /^(https?:\/\/|mailto:)[^\s()<>"'`\\]+$/i.test(v.trim()) ? v.trim() : null;
}

export function openPackage(bytes: Uint8Array, limits: ZipLimits = ZIP_LIMITS): PackageReader {
  let zip: ReturnType<typeof openZip>;
  try {
    zip = openZip(bytes, limits);
  } catch (e) {
    throw e instanceof ZipError ? new PptxError(`not a file this reader opens: ${e.message}`) : e;
  }
  // Part names compare without regard to case.
  const byLower = new Map(zip.names.map((n) => [n.toLowerCase(), n]));
  const real = (part: string) => byLower.get(part.toLowerCase()) ?? null;

  const wrap = <T>(f: () => T): T => {
    try {
      return f();
    } catch (e) {
      if (e instanceof ZipError || e instanceof XmlError) throw new PptxError(e.message);
      throw e;
    }
  };

  const ctName = real("[Content_Types].xml");
  if (!ctName) throw new PptxError("no content types: not an Office Open XML package");
  const ctRoot = wrap(() => parseXml(dec.decode(zip.read(ctName))));
  const defaults = new Map<string, string>();
  const overrides = new Map<string, string>();
  for (const d of kids(ctRoot, "ct:Default")) defaults.set((attr(d, "Extension") ?? "").toLowerCase(), attr(d, "ContentType") ?? "");
  for (const o of kids(ctRoot, "ct:Override")) overrides.set((attr(o, "PartName") ?? "").replace(/^\//, "").toLowerCase(), attr(o, "ContentType") ?? "");
  for (const ct of [...defaults.values(), ...overrides.values()]) if (refusedContentType(ct)) throw new PptxError(`the file holds macros or ActiveX controls (${ct}); save it as a plain presentation first`);

  const contentType = (part: string): string | null => {
    const o = overrides.get(part.toLowerCase());
    if (o !== undefined) return o;
    const ext = part.slice(part.lastIndexOf(".") + 1).toLowerCase();
    return defaults.get(ext) ?? null;
  };

  const relsCache = new Map<string, Rel[]>();
  const readRels = (relsPart: string, from: string): Rel[] => {
    const cached = relsCache.get(relsPart);
    if (cached) return cached;
    const name = real(relsPart);
    const out: Rel[] = [];
    if (name) {
      const root = wrap(() => parseXml(dec.decode(zip.read(name))));
      const seen = new Set<string>();
      for (const r of kids(root, "rel:Relationship")) {
        const id = attr(r, "Id");
        const type = attr(r, "Type");
        const target = attr(r, "Target");
        if (!id || !type || target === undefined || seen.has(id)) continue;
        seen.add(id);
        if (attr(r, "TargetMode") === "External") {
          out.push({ id, type, part: null, external: target });
          continue;
        }
        const resolved = resolveTarget(from, target);
        out.push({ id, type, part: resolved ? real(resolved) : null, external: null });
      }
    }
    relsCache.set(relsPart, out);
    return out;
  };

  const self: PackageReader = {
    names: zip.names.filter((n) => n !== ctName),
    has: (part) => real(part) !== null,
    contentType,
    bytes(part) {
      const name = real(part);
      if (!name) throw new PptxError(`no part ${part}`);
      return wrap(() => zip.read(name));
    },
    text(part) {
      const b = self.bytes(part);
      if (b.length > XML_PART_MAX) throw new PptxError(`an XML part larger than ${XML_PART_MAX} bytes: ${part}`);
      return dec.decode(b);
    },
    xml(part) {
      const src = self.text(part);
      return { root: wrap(() => parseXml(src)), src };
    },
    rels: (part) => readRels(relsPartOf(part), part),
    rootRels: () => readRels("_rels/.rels", ""),
  };
  return self;
}
