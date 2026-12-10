// Edit stamps: where a slide's text sits in its MDX source, written onto the
// rendered elements, so an editor can turn typing on the slide into a small change
// to the file. Only hosts that edit ask for them (a dev server, the hosted
// preview); the single-file build never adds them and refuses output that has them.
//
// - `data-lst-b="<file>#<from>-<to>"` on every top-level block of the file (a
//   paragraph, a heading, a list, a JSX element at the root).
// - `data-lst-i="<file>#<from>-<to>"` on every list item (`li`), from its marker
//   to the end of its content, so an editor can move or remove one bullet.
// - `data-lst-t="<file>|<from>,<to>,<exact>;...;-"` on every element with text
//   children: one entry per direct text child, in order, `-` for a text node the
//   compiler made up. `exact` is 1 when the source slice is the rendered text
//   verbatim (no escapes, no entities), so an offset into the rendered text is an
//   offset into the source.
//
// Offsets are UTF-16 code units into the file as the build read it (JavaScript
// string indices, the same units a Yjs text counts in). Stamps carry offsets only,
// never source text. Code (fenced blocks and inline code) is not stamped.

export const STAMP_BLOCK = "data-lst-b";
export const STAMP_TEXT = "data-lst-t";
export const STAMP_ITEM = "data-lst-i";

interface Pos {
  start?: { offset?: number };
  end?: { offset?: number };
}

interface HNode {
  type: string;
  tagName?: string;
  name?: string | null;
  value?: string;
  position?: Pos;
  children?: HNode[];
  properties?: Record<string, unknown>;
  attributes?: Array<{ type: string; name: string; value: unknown }>;
}

const STAMPABLE = new Set(["element", "mdxJsxFlowElement", "mdxJsxTextElement"]);

function range(node: HNode): [number, number] | null {
  const s = node.position?.start?.offset;
  const e = node.position?.end?.offset;
  return typeof s === "number" && typeof e === "number" && e >= s ? [s, e] : null;
}

function setAttr(node: HNode, name: string, value: string): void {
  if (node.type === "element") node.properties = { ...(node.properties ?? {}), [name]: value };
  else node.attributes = [...(node.attributes ?? []), { type: "mdxJsxAttribute", name, value }];
}

const isCode = (node: HNode) => node.type === "element" && (node.tagName === "code" || node.tagName === "pre");

/** One stamped text node of an MDX file: its range in the source (null for a text node
 *  the compiler made up, stamped `-`), whether the source is its text verbatim, and its
 *  text as it renders. */
export interface MdxTextSpan {
  from: number | null;
  to: number | null;
  exact: boolean;
  value: string;
}

/** The rehype plugin: `source` is the file as compiled, `file` its deck-relative path.
 *  `collect` is handed every stamped text node, in document order. */
export function rehypeEditStamps(opts: { source: string; file: string; collect?: (spans: MdxTextSpan[]) => void }) {
  const { source, file } = opts;
  return () => (tree: HNode) => {
    const spans: MdxTextSpan[] = [];
    for (const child of tree.children ?? []) {
      if (!STAMPABLE.has(child.type) || isCode(child)) continue;
      const r = range(child);
      if (r) setAttr(child, STAMP_BLOCK, `${file}#${r[0]}-${r[1]}`);
    }
    const walk = (node: HNode) => {
      if (isCode(node)) return;
      const kids = node.children ?? [];
      if (node.type === "element" && node.tagName === "li") {
        const r = range(node);
        if (r) setAttr(node, STAMP_ITEM, `${file}#${r[0]}-${r[1]}`);
      }
      // A text of no-break spaces counts: it is an empty list item an editor wrote to
      // be typed into.
      if (STAMPABLE.has(node.type) && kids.some((k) => k.type === "text" && !!k.value && /[^ \t\n\r]/.test(k.value))) {
        const entries = kids
          .filter((k) => k.type === "text")
          .map((k) => {
            const r = range(k);
            if (!r) {
              spans.push({ from: null, to: null, exact: false, value: k.value ?? "" });
              return "-";
            }
            const exact = source.slice(r[0], r[1]) === k.value ? 1 : 0;
            spans.push({ from: r[0], to: r[1], exact: exact === 1, value: k.value ?? "" });
            return `${r[0]},${r[1]},${exact}`;
          });
        setAttr(node, STAMP_TEXT, `${file}|${entries.join(";")}`);
      }
      kids.forEach(walk);
    };
    walk(tree);
    opts.collect?.(spans);
  };
}

/** The message for output that still carries stamps. */
export const STAMPED_OUTPUT = "The built deck contains edit stamps (data-lst-t, data-lst-b, data-lst-i), which only a dev server or an editor's preview adds. Build the deck without them.";

/** A stamp attribute by its whole name: `data-lst-i` but not `data-lst-image`, so a
 *  component of a deck may use attribute names that merely start like a stamp. */
const STAMP_NAME = /data-lst-[tbi](?![\w-])/;

/** Whether built code carries edit stamps. */
export function hasStamps(code: string): boolean {
  return STAMP_NAME.test(code);
}
