// XML: escaping for the writer, and a small, strict parser for the reader. The parser
// reads well-formed XML only and refuses any document type declaration outright (no
// entities of a file's own, so no expansion and no outside entity is ever fetched). The
// five predefined entities and character references are the only ones it knows.
//
// Element and attribute names come back under fixed prefixes for the namespaces the core
// reads (`p:`, `a:`, `r:`, `c:` and the package ones), whatever prefixes a file chose, so
// the reader never depends on a writer's choice. Every element keeps where it was in the
// source, so an element outside the core can be carried back byte for byte.

const ESC: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" };
// Characters XML 1.0 cannot hold at all: dropped on the way out.
const NOT_XML = /[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g;

/** Text or an attribute value, escaped. */
export const esc = (s: string | number): string => String(s).replace(NOT_XML, "").replace(/[&<>"']/g, (c) => ESC[c]!);

export const XML_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';

/** The namespaces the core reads, by the prefix the reader gives them. */
export const NS = {
  p: "http://schemas.openxmlformats.org/presentationml/2006/main",
  a: "http://schemas.openxmlformats.org/drawingml/2006/main",
  r: "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
  c: "http://schemas.openxmlformats.org/drawingml/2006/chart",
  ct: "http://schemas.openxmlformats.org/package/2006/content-types",
  rel: "http://schemas.openxmlformats.org/package/2006/relationships",
  p14: "http://schemas.microsoft.com/office/powerpoint/2010/main",
  ds: "http://schemas.openxmlformats.org/officeDocument/2006/customXml",
  x: "http://schemas.openxmlformats.org/spreadsheetml/2006/main",
  lst: "https://liebstoeckel.app/ns/deck/1",
} as const;
const PREFIX_OF = new Map<string, string>(Object.entries(NS).map(([k, v]) => [v, k]));

export interface XmlEl {
  /** `prefix:local` with the reader's prefix for a known namespace, else as written. */
  name: string;
  attrs: Record<string, string>;
  children: XmlNode[];
  /** Where the element is in the source (start of `<` to the end of its close). */
  from: number;
  to: number;
  /** The namespace declarations in scope at the element, by the prefixes the file used. */
  scope: ReadonlyMap<string, string>;
}
export type XmlNode = XmlEl | string;

export class XmlError extends Error {}

const LIMITS = { depth: 256, attrs: 256 };

function decode(s: string, at: number): string {
  if (!s.includes("&")) return s;
  return s.replace(/&(#x[0-9A-Fa-f]{1,6}|#[0-9]{1,7}|[A-Za-z]+);?/g, (m, ref: string) => {
    if (!m.endsWith(";")) throw new XmlError(`a stray & near ${at}`);
    if (ref[0] === "#") {
      const code = ref[1] === "x" ? parseInt(ref.slice(2), 16) : parseInt(ref.slice(1), 10);
      if (!(code === 9 || code === 10 || code === 13 || (code >= 0x20 && code <= 0xd7ff) || (code >= 0xe000 && code <= 0xfffd) || (code >= 0x10000 && code <= 0x10ffff))) throw new XmlError(`a character reference XML cannot hold near ${at}`);
      return String.fromCodePoint(code);
    }
    const known: Record<string, string> = { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" };
    if (!Object.hasOwn(known, ref)) throw new XmlError(`an entity the reader does not know (&${ref};) near ${at}`);
    return known[ref]!;
  });
}

const NAME = /^[A-Za-z_][\w.\-]*(?::[A-Za-z_][\w.\-]*)?$/;

/** Parse a document; throws XmlError on anything it will not read. */
export function parseXml(src: string): XmlEl {
  if (/<!DOCTYPE/i.test(src) || /<!ENTITY/i.test(src)) throw new XmlError("a document type declaration (refused: no entities of a file's own)");
  let i = 0;
  const n = src.length;
  if (src.charCodeAt(0) === 0xfeff) i = 1;
  const stack: Array<{ el: XmlEl; raw: string; nsDecl: Map<string, string> }> = [];
  let root: XmlEl | null = null;

  const canon = (raw: string, scope: ReadonlyMap<string, string>, isAttr: boolean): string => {
    const c = raw.indexOf(":");
    if (c < 0) {
      if (isAttr) return raw;
      const uri = scope.get("");
      const p = uri ? PREFIX_OF.get(uri) : undefined;
      return p ? `${p}:${raw}` : raw;
    }
    const prefix = raw.slice(0, c);
    if (prefix === "xml" || prefix === "xmlns") return raw;
    const uri = scope.get(prefix);
    if (uri === undefined) throw new XmlError(`an undeclared prefix ${prefix}`);
    const p = PREFIX_OF.get(uri);
    return p ? `${p}:${raw.slice(c + 1)}` : raw;
  };

  while (i < n) {
    const lt = src.indexOf("<", i);
    const textEnd = lt < 0 ? n : lt;
    if (textEnd > i) {
      const t = src.slice(i, textEnd);
      if (stack.length) stack[stack.length - 1]!.el.children.push(decode(t, i));
      else if (t.trim()) throw new XmlError("text outside the root element");
    }
    if (lt < 0) break;
    i = lt;
    if (src.startsWith("<?", i)) {
      const end = src.indexOf("?>", i + 2);
      if (end < 0) throw new XmlError("an unclosed processing instruction");
      i = end + 2;
      continue;
    }
    if (src.startsWith("<!--", i)) {
      const end = src.indexOf("-->", i + 4);
      if (end < 0) throw new XmlError("an unclosed comment");
      i = end + 3;
      continue;
    }
    if (src.startsWith("<![CDATA[", i)) {
      const end = src.indexOf("]]>", i + 9);
      if (end < 0 || !stack.length) throw new XmlError("a CDATA section out of place");
      stack[stack.length - 1]!.el.children.push(src.slice(i + 9, end));
      i = end + 3;
      continue;
    }
    if (src.startsWith("<!", i)) throw new XmlError("a declaration the reader does not read");
    if (src[i + 1] === "/") {
      const end = src.indexOf(">", i);
      if (end < 0) throw new XmlError("an unclosed end tag");
      const raw = src.slice(i + 2, end).trim();
      const top = stack.pop();
      if (!top || top.raw !== raw) throw new XmlError(`a mismatched end tag </${raw}>`);
      top.el.to = end + 1;
      i = end + 1;
      if (!stack.length) root = top.el;
      continue;
    }
    // A start tag: its name, then attributes up to > or />.
    let j = i + 1;
    while (j < n && !/[\s/>]/.test(src[j]!)) j++;
    const raw = src.slice(i + 1, j);
    if (!NAME.test(raw)) throw new XmlError(`a malformed element name near ${i}`);
    const rawAttrs: Array<[string, string]> = [];
    let self = false;
    for (;;) {
      while (j < n && /\s/.test(src[j]!)) j++;
      if (j >= n) throw new XmlError("an unclosed start tag");
      if (src[j] === ">") {
        j++;
        break;
      }
      if (src[j] === "/" && src[j + 1] === ">") {
        self = true;
        j += 2;
        break;
      }
      const eq = src.indexOf("=", j);
      if (eq < 0) throw new XmlError("an attribute without a value");
      const an = src.slice(j, eq).trim();
      if (!NAME.test(an)) throw new XmlError(`a malformed attribute name near ${j}`);
      let k = eq + 1;
      while (/\s/.test(src[k] ?? "")) k++;
      const q = src[k];
      if (q !== '"' && q !== "'") throw new XmlError("an unquoted attribute value");
      const close = src.indexOf(q, k + 1);
      if (close < 0) throw new XmlError("an unclosed attribute value");
      const v = src.slice(k + 1, close);
      if (v.includes("<")) throw new XmlError("a < in an attribute value");
      rawAttrs.push([an, decode(v, k)]);
      if (rawAttrs.length > LIMITS.attrs) throw new XmlError("too many attributes");
      j = close + 1;
    }
    if (stack.length >= LIMITS.depth) throw new XmlError("elements nested too deep");
    if (!stack.length && root) throw new XmlError("a second root element");
    const outer = stack.length ? stack[stack.length - 1]!.el.scope : new Map<string, string>();
    const nsDecl = new Map<string, string>();
    for (const [an, v] of rawAttrs) {
      if (an === "xmlns") nsDecl.set("", v);
      else if (an.startsWith("xmlns:")) nsDecl.set(an.slice(6), v);
    }
    const scope = nsDecl.size ? new Map([...outer, ...nsDecl]) : outer;
    const attrs: Record<string, string> = Object.create(null);
    for (const [an, v] of rawAttrs) {
      if (an === "xmlns" || an.startsWith("xmlns:")) continue;
      const key = canon(an, scope, true);
      if (Object.hasOwn(attrs, key)) throw new XmlError(`a repeated attribute ${an}`);
      attrs[key] = v;
    }
    const el: XmlEl = { name: canon(raw, scope, false), attrs, children: [], from: i, to: j, scope };
    if (stack.length) stack[stack.length - 1]!.el.children.push(el);
    if (self) {
      if (!stack.length) root = el;
    } else stack.push({ el, raw, nsDecl });
    i = j;
  }
  if (stack.length || !root) throw new XmlError("the document ends inside an element");
  return root;
}

// ---- reading helpers ----

export const kids = (el: XmlEl | undefined | null, name?: string): XmlEl[] => (el ? (el.children.filter((c) => typeof c !== "string" && (!name || c.name === name)) as XmlEl[]) : []);
export const kid = (el: XmlEl | undefined | null, name: string): XmlEl | undefined => kids(el, name)[0];
/** The first element down a path of names (`kid(kid(el, a), b)`). */
export const path = (el: XmlEl | undefined | null, ...names: string[]): XmlEl | undefined => names.reduce<XmlEl | undefined>((e, nm) => kid(e, nm), el ?? undefined);
export const textOf = (el: XmlEl | undefined | null): string => (el ? el.children.map((c) => (typeof c === "string" ? c : textOf(c))).join("") : "");
export const attr = (el: XmlEl | undefined | null, name: string): string | undefined => (el ? el.attrs[name] : undefined);
export const intAttr = (el: XmlEl | undefined | null, name: string): number | undefined => {
  const v = attr(el, name);
  if (v === undefined || !/^-?\d{1,15}$/.test(v)) return undefined;
  return Number(v);
};

/** An element's source, with the namespace declarations in scope that it does not declare
 *  itself added to its start tag, so it stands on its own. */
export function rawElement(src: string, el: XmlEl): string {
  const text = src.slice(el.from, el.to);
  const head = /^<[^\s/>]+/.exec(text)![0];
  const own = new Set<string>();
  for (const m of text.slice(0, text.indexOf(">")).matchAll(/\sxmlns(?::([\w.\-]+))?\s*=/g)) own.add(m[1] ?? "");
  const decl = [...el.scope].filter(([p]) => !own.has(p)).map(([p, u]) => ` ${p ? `xmlns:${p}` : "xmlns"}="${esc(u)}"`).join("");
  return head + decl + text.slice(head.length);
}
