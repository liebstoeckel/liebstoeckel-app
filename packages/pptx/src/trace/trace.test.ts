// The tracing's parts without a browser: which literals a slide's source has, marking them,
// pairing text nodes with them, a text box's stretches, patching a literal (hostile words
// included), the trace in the manifest, and what an import makes of a file's changes, with
// the tampered cases refused. The marked build is stood in for by marking a captured slide's
// text nodes the way the build would.
import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { parseXml } from "../xml";
import { MANIFEST_NS } from "../ids";
import { capturePage, layoutSignature, relayoutSvg, settled } from "../walk/capture";
import { planSlide } from "../walk/plan";
import type { Capture } from "../walk/types";
import type { SlidePage, SlideRenderer } from "../source/model";
import { literalOfNodes, normalize, planPatch, segmentsOf, textNodes, traceBoxes, tracedNodes, traceStats, type Seg } from "./boxes";
import { printOf, readTrace, traceXml, TRACE_VERSION, type SlideTrace } from "./format";
import { checkTrace, settleWalked, TraceMismatch, walkedChanges, type WalkedSlideIn } from "./import";
import { cookJsxText, findLiterals, lineOf, markOf, markSource, marksIn, patchLiteral, stripMarks, traceable, type Literal } from "./tsx";

const fixture = async (name: string): Promise<Capture> => Bun.file(join(import.meta.dir, "../walk/fixtures", `${name}.json`)).json();
const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

const SRC = `import { Title, Card } from "./ui";
const data = [{ label: "Monthly active" }];
export default function S() {
  const name = "Ada";
  return (
    <div className="flex gap-4">
      <Title>A strong quarter,
        at a glance.</Title>
      <Card caption="Daily close &amp; open" className="p-4" tone="accent" />
      <p>{"In braces"} and {\`a template\`}</p>
      <p>{\`Hello \${name}\`}</p>
      <span>{data[0].label}</span>
      <div title="not words">Fish &amp; chips</div>
    </div>
  );
}
`;

describe("literals", () => {
  test("JSX text, a component's string prop, a string or template in braces; never a look or data", async () => {
    const lits = await findLiterals(SRC, "s.tsx");
    const values = lits.map((l) => `${l.kind}:${l.value}`);
    expect(values).toEqual(["jsx-text:A strong quarter, at a glance.", "jsx-attr:Daily close & open", "string:In braces", "jsx-text: and ", "template:a template", "jsx-text:Fish & chips"]);
    for (const v of ["p-4", "accent", "not words", "Monthly active", "Ada", "flex gap-4", "Hello"]) expect(values.join("|")).not.toContain(v);
    expect(lits.map((l) => SRC.slice(l.start, l.end))).toEqual(["A strong quarter,\n        at a glance.", '"Daily close &amp; open"', '"In braces"', " and ", "`a template`", "Fish &amp; chips"]);
    expect(lits.map((l) => l.n)).toEqual([0, 1, 2, 3, 4, 5]);
  });

  test("JSX text renders as JSX trims it; MDX is not read", () => {
    expect(cookJsxText("\n          Data,\n          ")).toBe("Data,");
    expect(cookJsxText(" hello\n  world ")).toBe(" hello world ");
    expect(cookJsxText("a &unknown; b")).toBeNull();
    expect(traceable("slides/07-dx.mdx")).toBe(false);
    expect(traceable("slides/01-title.tsx")).toBe(true);
  });

  test("a marker at the start of each literal's words, the rest of the source as it was", async () => {
    const lits = await findLiterals(SRC, "s.tsx");
    const marked = markSource(SRC, lits);
    expect(stripMarks(marked)).toBe(SRC);
    expect(marked).toContain(`<Title>${markOf(0)}A strong quarter,`);
    expect(marked).toContain(`caption="${markOf(1)}Daily close`);
    const again = await findLiterals(marked, "s.tsx");
    expect(again.map((l) => marksIn(l.value))).toEqual(lits.map((l) => [l.n]));
  });
});

/** A slide's capture as the marked build would show it: each text node that is exactly one
 *  of the literals' words gets that literal's marker. */
function markCapture(cap: Capture, lits: readonly Literal[]): Capture {
  const out = structuredClone(cap);
  for (const x of out.inline) {
    if (x.kind !== "text") continue;
    const l = lits.find((y) => y.value === x.segs.map((s) => s.text).join(""));
    if (l && x.segs[0]) x.segs[0].text = markOf(l.n) + x.segs[0].text;
  }
  return out;
}

const node = (text: string, style: { whiteSpace?: string; transform?: string } = {}) => ({ kind: "text" as const, el: 0, segs: [{ text, box: null }], style: { family: "", size: 10, weight: 400, italic: false, color: "", transform: style.transform ?? "none", letterSpacing: 0, lineHeight: 0, decoration: "none", align: "left", whiteSpace: style.whiteSpace ?? "normal", opacity: 1, variation: "normal" } });

describe("text nodes and boxes", () => {
  test("why a node is computed: repeated, reshaped, from elsewhere, several, white space, case, unpaired", () => {
    const lits: Literal[] = ["Title", "Twice", "label", "a", "b", "Code", "lower", "Shout"].map((value, n) => ({ n, kind: "jsx-text" as const, start: 0, end: 1, value }));
    const walk = { els: [], inline: [node("Title"), node("Twice"), node("Twice"), node("LABEL!"), node("42"), node("ab"), node("Code", { whiteSpace: "pre" }), node("lower", { transform: "capitalize" }), node("Shout", { transform: "uppercase" }), node("gone")] } as unknown as Capture;
    const marked = { els: [], inline: [node(`${markOf(0)}Title`), node(`${markOf(1)}Twice`), node(`${markOf(1)}Twice`), node(`${markOf(2)}LABEL!`), node("42"), node(`${markOf(3)}a${markOf(4)}b`), node(`${markOf(5)}Code`), node(`${markOf(6)}lower`), node(`${markOf(7)}Shout`)] } as unknown as Capture;
    expect(tracedNodes(walk, marked, lits).map((x) => x.why)).toEqual(["literal", "repeated", "repeated", "reshaped", "no-literal", "several", "white-space", "text-transform", "literal", "unpaired"]);
    expect(literalOfNodes(walk, marked, lits).slice(0, 2)).toEqual([0, null]);
  });

  test("a box's stretches: each node's words, the space between nodes none's", () => {
    expect(segmentsOf("Data,\nin motion.", [{ text: "Data,", lit: 0 }, { text: "in ", lit: 1 }, { text: "motion", lit: 2 }, { text: ".", lit: null }])).toEqual([
      [0, 5, 0],
      [6, 8, 1],
      [9, 15, 2],
      [15, 16, -1],
    ]);
    expect(segmentsOf("Other words", [{ text: "Data", lit: 0 }])).toBeNull();
  });

  test("a captured slide: its title traces to its literal, its data-driven labels are computed", async () => {
    const source = await Bun.file(join(import.meta.dir, "../../../../presentations/visx-showcase/slides/02-stats.tsx")).text();
    const lits = await findLiterals(source, "02-stats.tsx");
    const cap = await fixture("visx-showcase-02");
    const nodes = planSlide(cap);
    const boxes = traceBoxes(nodes, cap, markCapture(cap, lits), lits);
    const title = boxes.find((b) => normalize(b.text) === "A strong quarter, at a glance.")!;
    const lit = lits.find((l) => l.value === "A strong quarter, at a glance.")!;
    expect(title.segs).toEqual([[0, "A strong quarter, at a glance.".length, lit.n]]);
    const label = boxes.find((b) => normalize(b.text).toLowerCase() === "monthly active")!;
    expect(label.segs.every(([, , l]) => l === -1)).toBe(true);
    // The kicker is set in capitals by its style, and still traces to its literal.
    const kicker = boxes.find((b) => normalize(b.text).toLowerCase().startsWith("by the numbers"))!;
    expect(kicker.segs.some(([, , l]) => l >= 0)).toBe(true);
    expect(traceBoxes(nodes, cap, null, lits).every((b) => b.segs.every(([, , l]) => l === -1))).toBe(true);
    const stats = traceStats(nodes, cap, markCapture(cap, lits), lits);
    expect(stats.find((x) => x.item === title.item)?.why).toBe("literal");
    expect(textNodes(cap).length).toBeGreaterThan(0);
  });
});

describe("an edit back into the source", () => {
  test("words changed within one literal patch it; computed, across, deleted are said", () => {
    const lits: Literal[] = [
      { n: 0, kind: "jsx-text", start: 0, end: 5, value: "Data," },
      { n: 1, kind: "jsx-text", start: 6, end: 9, value: "in " },
    ];
    const segs: Seg[] = [[0, 5, 0], [6, 8, 1], [9, 15, -1], [15, 16, -1]];
    expect(planPatch("Data, in motion.", "Data, in motion.", segs, lits)).toBeNull();
    expect(planPatch("Data, in motion.", "Data, of motion.", segs, lits)).toEqual({ lit: 1, value: "of " });
    expect(planPatch("Data, in motion.", "Data, now in motion.", segs, lits)).toEqual({ lit: 1, value: "now in " });
    expect(planPatch("Data, in motion.", "Data, in action.", segs, lits)).toMatchObject({ refuse: "computed" });
    expect(planPatch("Data, in motion.", "Facts on motion.", segs, lits)).toMatchObject({ refuse: "across" });
    expect(planPatch("Data, in motion.", "Data, motion.", segs, lits)).toHaveProperty("refuse");
    expect(planPatch("Data, in motion.", "Data, in motion!", [[0, 16, 7]], lits)).toMatchObject({ refuse: "literal-index" });
  });

  test("JSX text, a string prop, a string and a template: only the literal's text changes", async () => {
    const lits = await findLiterals(SRC, "s.tsx");
    const cases: Array<[number, string, string]> = [
      [0, "A strong year, at a glance.", "<Title>A strong year, at a glance.</Title>"],
      [1, 'Close "&" open', `caption={"Close \\"&\\" open"}`],
      [1, "Daily open", 'caption="Daily open"'],
      [2, "It's in braces", `{"It's in braces"}`],
      [4, "a `tick` ${x}", "{`a \\`tick\\` \\${x}`}"],
      [5, "Fish & <chips>", "Fish &amp; &lt;chips&gt;"],
    ];
    for (const [n, value, expected] of cases) {
      const l = lits[n]!;
      const out = await patchLiteral(SRC, "s.tsx", l, value);
      expect(out).toContain(expected);
      expect(out.slice(0, l.start)).toBe(SRC.slice(0, l.start));
      expect(out.slice(out.length - (SRC.length - l.end))).toBe(SRC.slice(l.end));
    }
  });

  test("hostile words never leave their literal", async () => {
    const lits = await findLiterals(SRC, "s.tsx");
    const hostile = ["</Title><script>alert(1)</script>", "{process.exit(1)}", '"} onClick={() => 1} x="', "`; throw 1; `", "${globalThis.x = 1}", "&lt;b&gt;", "  line", "x */ y /* z"];
    for (const l of lits) {
      for (const h of hostile) {
        let out: string;
        try {
          out = await patchLiteral(SRC, "s.tsx", l, h);
        } catch {
          continue; // refused: nothing written
        }
        const again = await findLiterals(out, "s.tsx");
        expect(again.length).toBe(lits.length);
        expect(again[l.n]!.value).toBe(h);
        // Every other literal is as it was, and nothing outside the literal changed.
        for (const o of lits) if (o.n !== l.n) expect(again[o.n]!.value).toBe(o.value);
        expect(out.slice(0, l.start)).toBe(SRC.slice(0, l.start));
      }
    }
  });

  test("an upper-cased box: the edit goes in as typed, the style keeps the capitals", () => {
    const lits: Literal[] = [{ n: 0, kind: "jsx-text", start: 0, end: 20, value: "By the numbers" }];
    expect(planPatch("By the numbers", "By the figures", [[0, 14, 0]], lits)).toEqual({ lit: 0, value: "By the figures" });
  });

  test("JSX text keeps its own leading and trailing white space", async () => {
    const src = "const a = <h1>\n  Data,\n  <br />\n  in <span>motion</span>.\n</h1>;\n";
    const inText = (await findLiterals(src, "a.tsx")).find((x) => x.value === "in ")!;
    expect(await patchLiteral(src, "a.tsx", inText, "of ")).toBe("const a = <h1>\n  Data,\n  <br />\n  of <span>motion</span>.\n</h1>;\n");
  });
});

const H = (c: string) => c.repeat(32);

describe("the trace in the manifest", () => {
  test("goes in and comes out as it was, every character kept", () => {
    const t: SlideTrace = {
      version: TRACE_VERSION,
      tracer: "tsx-literals",
      lits: [{ n: 0, kind: "jsx-attr", start: 1, end: 9, value: 'Two "&" <one>\u000b\u0001 \ud800' }],
      items: [
        { id: "walk.t1", geom: H("a"), look: H("b"), text: "Two & <one>\nline", segs: [[0, 11, 0]] },
        { id: "walk.g2.s1", geom: H("c"), look: H("d") },
      ],
    };
    const xml = `<lst:carried xmlns:lst="${MANIFEST_NS}" walk="1" file="s.tsx" sha256="${"a".repeat(64)}">source${traceXml(t)}</lst:carried>`;
    const el = parseXml(xml);
    expect(readTrace(el.children.find((c) => typeof c !== "string" && c.name === "lst:trace") as never)).toEqual(t);
  });

  test("another version or a trace that does not read is no trace", () => {
    const read = (x: string) => readTrace(parseXml(x.replace("<lst:trace ", `<lst:trace xmlns:lst="${MANIFEST_NS}" `)));
    expect(read('<lst:trace version="2" tracer="tsx-literals"/>')).toMatchObject({ problem: expect.stringContaining("version") });
    expect(read('<lst:trace version="1" tracer="eval"/>')).toHaveProperty("problem");
    expect(read('<lst:trace version="1" tracer="tsx-literals"><lst:lit n="0" kind="code" start="0" end="1">"x"</lst:lit></lst:trace>')).toHaveProperty("problem");
    expect(read(`<lst:trace version="1" tracer="tsx-literals"><lst:item id="../x" geom="${H("a")}" look="${H("a")}"/></lst:trace>`)).toHaveProperty("problem");
    expect(read(`<lst:trace version="1" tracer="tsx-literals"><lst:item id="walk.t1" geom="${H("a")}" look="${H("a")}">not json</lst:item></lst:trace>`)).toHaveProperty("problem");
    expect(read(`<lst:trace version="1" tracer="tsx-literals"><lst:item id="walk.t1" geom="${H("a")}" look="${H("a")}" segs="0,99999999999,0"/></lst:trace>`)).toHaveProperty("problem");
  });

  test("an item's print: place, look and words apart", () => {
    const base = { kind: "text" as const, id: "walk.t1", frame: { x: 0, y: 0, w: 10, h: 10 }, style: { size: 20, font: "body" as const }, paragraphs: [{ level: 0 as const, runs: [{ text: "Hello", marks: {} }] }] };
    const p = printOf(base as never);
    expect(printOf({ ...base, frame: { x: 5, y: 0, w: 10, h: 10 } } as never)).toMatchObject({ look: p.look, text: p.text });
    expect(printOf({ ...base, paragraphs: [{ level: 0, runs: [{ text: "Bye", marks: {} }] }] } as never)).toMatchObject({ geom: p.geom, look: p.look, text: "Bye" });
    expect(printOf({ ...base, style: { size: 30, font: "body" } } as never).look).not.toBe(p.look);
  });
  test("a group carried as its XML: another writer's spelling of it is the same look", () => {
    const NS = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"';
    const png = { name: "ppt/media/a.png", contentType: "image/png", data: new Uint8Array([1, 2, 3]) };
    const group = (xml: string, rid: string, x = 0) => ({ kind: "carried", id: "walk.g4", frame: { x, y: 0, w: 10, h: 10 }, picture: null, why: "a group", part: { xml, rels: [{ id: rid, type: "image", target: { part: png } }] } });
    const ours = `<p:grpSp ${NS}><p:nvGrpSpPr><p:cNvPr id="5" name="lst:s/walk.g4"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/></a:xfrm></p:grpSpPr><p:sp><p:txBody><a:p/><a:p><a:r><a:t>Hi</a:t></a:r></a:p></p:txBody></p:sp><p:pic><p:blipFill><a:blip r:embed="rId2"/></p:blipFill></p:pic></p:grpSp>`;
    const saved = ours.replace('id="5"', 'id="9"').replace("<p:cNvGrpSpPr/>", "<p:cNvGrpSpPr></p:cNvGrpSpPr>").replace("<a:p/>", "<a:p></a:p>").replace("rId2", "rId7").replace("<p:blipFill>", '<p:blipFill rotWithShape="1">');
    const a = printOf(group(ours, "rId2") as never);
    expect(printOf(group(saved, "rId7") as never)).toEqual(a);
    expect(a.text).toBe("\nHi");
    // Moved, its words or its colors changed: told apart.
    expect(printOf(group(ours, "rId2", 5) as never)).toMatchObject({ look: a.look, text: a.text });
    expect(printOf(group(ours.replace("Hi", "Bye"), "rId2") as never)).toMatchObject({ geom: a.geom, look: a.look, text: "\nBye" });
    expect(printOf(group(ours.replace("<a:p/>", '<a:p><a:pPr algn="r"/></a:p>'), "rId2") as never).look).not.toBe(a.look);
    expect(printOf({ ...group(ours, "rId2"), part: { xml: ours, rels: [{ id: "rId2", type: "image", target: { part: { ...png, data: new Uint8Array([9]) } } }] } } as never).look).not.toBe(a.look);
  });
});

describe("a file's changes on a walked slide", () => {
  const trace: SlideTrace = {
    version: TRACE_VERSION,
    tracer: "tsx-literals",
    lits: [],
    items: [
      { id: "walk.t1", geom: H("1"), look: H("2"), text: "Two years,\none line." },
      { id: "walk.p3", geom: H("3"), look: H("4") },
      { id: "walk.s4", geom: H("5"), look: H("6") },
    ],
  };
  test("each by id and kind", () => {
    expect(walkedChanges(trace, new Map(trace.items.map((i) => [i.id, i])))).toEqual([]);
    const now = new Map([
      ["walk.t1", { geom: H("1"), look: H("2"), text: "Two years, one line." }],
      ["walk.p3", { geom: H("9"), look: H("4") }],
      ["layer.n1", { geom: H("7"), look: H("8") }],
    ]);
    expect(walkedChanges(trace, now).map((c) => `${c.item}:${c.kind}`)).toEqual(["walk.p3:moved", "walk.s4:removed", "layer.n1:added"]);
  });
});

// ---- the import: checks, patches, reports ----

const REAL = `export default function S() {
  return <div><h1>A strong quarter</h1><p>{label}</p></div>;
}
const label = "computed";
`;
const FILE = "slides/s.tsx";

async function slideIn(source = REAL, over: Partial<WalkedSlideIn> = {}, words = "A strong year"): Promise<WalkedSlideIn> {
  const lits = await findLiterals(source, FILE);
  const trace: SlideTrace = {
    version: TRACE_VERSION,
    tracer: "tsx-literals",
    lits,
    items: [
      { id: "walk.t1", geom: H("a"), look: H("b"), text: "A strong quarter", segs: [[0, 16, 0]] },
      { id: "walk.t2", geom: H("c"), look: H("d"), text: "computed", segs: [[0, 8, -1]] },
    ],
  };
  const now = new Map([
    ["walk.t1", { geom: H("a"), look: H("b"), text: words }],
    ["walk.t2", { geom: H("c"), look: H("d"), text: "computed" }],
  ]);
  return { n: 2, id: "s", index: 1, deckFile: FILE, deckText: REAL, carried: { file: FILE, sha256: sha256(source), text: source }, trace, now, ...over };
}

/** A renderer that shows, as the slide's text nodes, the JSX text of the page it is handed. */
function showing(): SlideRenderer & { pages: string[] } {
  const pages: string[] = [];
  const page = (html: string): SlidePage => ({
    async evaluate(fn) {
      if (fn === (capturePage as unknown)) return { els: [], inline: [...html.matchAll(/>([^<>{}]+)</g)].map((m) => node(m[1]!)), origin: { x: 0, y: 0 }, k: 1 } as never;
      if (fn === (settled as unknown)) return true as never;
      if (fn === (layoutSignature as unknown)) return "still" as never;
      if (fn === (relayoutSvg as unknown)) return 0 as never;
      return true as never;
    },
    screenshot: async () => new Uint8Array(),
    wait: async () => {},
    advance: async () => {},
  });
  return {
    pages,
    render: async () => new Map(),
    count: async () => 0,
    async visit(indices, fn, o = {}) {
      pages.push(o.html ?? "");
      for (const i of indices) await fn(i, page(o.html ?? ""));
    },
  };
}

const build = async (_dir: string, overrides: ReadonlyMap<string, string>) => [...overrides.values()].join("\n");

describe("the import of a walked slide", () => {
  test("a text edit within one literal patches it, once the slide shows it", async () => {
    const r = showing();
    const out = await settleWalked([await slideIn()], { dir: "/deck", renderer: r, build });
    expect(out.write.get(FILE)).toBe(REAL.replace("A strong quarter", "A strong year"));
    expect(out.patched).toEqual(new Set(["s"]));
    expect(out.findings).toEqual([{ slide: 2, item: "walk.t1", kind: "text-patched", source: { file: FILE, line: 2 }, next: expect.any(String) }]);
    expect(r.pages.length).toBe(1);
  });

  test("without Chromium the edit is reported, never taken", async () => {
    const out = await settleWalked([await slideIn()], { dir: "/deck", renderer: null, build });
    expect(out.write.size).toBe(0);
    expect(out.findings[0]).toMatchObject({ kind: "text-reverted", check: "patch_unverified" });
  });

  test("a deck that does not build, or a slide that does not show the words: reverted, said which", async () => {
    const broken = await settleWalked([await slideIn()], { dir: "/deck", renderer: showing(), build: async () => { throw new Error("no"); } });
    expect(broken.findings[0]).toMatchObject({ kind: "text-reverted", check: "build" });
    const hidden = await settleWalked([await slideIn()], { dir: "/deck", renderer: showing(), build: async () => "<p>other words</p>" });
    expect(hidden.findings[0]).toMatchObject({ kind: "text-reverted", check: "show" });
    expect(hidden.write.size + broken.write.size).toBe(0);
  });

  test("computed words, a move, a new item: reported by id, the source kept", async () => {
    const s = await slideIn(REAL, {}, "A strong quarter");
    s.now.set("walk.t2", { geom: H("9"), look: H("d"), text: "other" });
    s.now.set("layer.n1", { geom: H("e"), look: H("f") });
    const out = await settleWalked([s], { dir: "/deck", renderer: showing(), build });
    expect(out.write.size).toBe(0);
    expect(out.findings.map((f) => `${f.item}:${f.kind}`)).toEqual(["walk.t2:moved", "walk.t2:text-computed", "layer.n1:added"]);
  });

  test("the deck changed the slide since the export: the edit is reported", async () => {
    const out = await settleWalked([await slideIn(REAL, { deckText: `${REAL}// changed\n` })], { dir: "/deck", renderer: showing(), build });
    expect(out.write.size).toBe(0);
    expect(out.findings[0]).toMatchObject({ kind: "text-reverted", check: "source-changed" });
  });

  test("words a literal cannot take from a file: reported", async () => {
    const out = await settleWalked([await slideIn(REAL, {}, "A strong \\ year")], { dir: "/deck", renderer: showing(), build });
    expect(out.findings[0]).toMatchObject({ kind: "text-reverted", check: "characters" });
  });

  test("a tampered file is refused before anything is planned", async () => {
    const refuse = async (s: WalkedSlideIn, reason: string) => {
      const err = await checkTrace("/deck", s).then(() => null, (e) => e);
      expect(err).toBeInstanceOf(TraceMismatch);
      expect((err as TraceMismatch).reason).toBe(reason as never);
      await expect(settleWalked([s], { dir: "/deck", renderer: showing(), build })).rejects.toBeInstanceOf(TraceMismatch);
    };
    const evil = REAL.replace("return", "(globalThis as any).x = 1;\n  return");
    // Its copy of the source swapped for other code, the real hash kept.
    const swapped = await slideIn(evil);
    swapped.carried = { ...swapped.carried, sha256: sha256(REAL) };
    await refuse(swapped, "source-hash");
    // A trace whose literals are not the source's.
    const moved = await slideIn();
    moved.trace.lits = [{ ...moved.trace.lits[0]!, start: moved.trace.lits[0]!.start + 1 }, ...moved.trace.lits.slice(1)];
    await refuse(moved, "literals");
    const reworded = await slideIn();
    reworded.trace.lits = [{ ...reworded.trace.lits[0]!, value: "Other words" }, ...reworded.trace.lits.slice(1)];
    await refuse(reworded, "literals");
    // A stretch naming a literal the source does not have.
    const index = await slideIn();
    index.trace.items[0]!.segs = [[0, 16, 42]];
    await refuse(index, "literal-index");
    // A path outside the deck, or not the deck's file for the slide.
    const outside = await slideIn();
    outside.carried = { ...outside.carried, file: "../outside.tsx" };
    await refuse(outside, "path");
    const other = await slideIn();
    other.carried = { ...other.carried, file: "slides/other.tsx" };
    await refuse(other, "path");
  });

  test("a line of a literal is counted from 1", () => {
    expect(lineOf("a\nb\nc", 4)).toBe(3);
  });
});
