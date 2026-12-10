// A drawn slide out and back with its trace, end to end but without a browser: the walk and
// the marked build are stood in for by a captured visx-showcase slide (its kicker and title
// are literals of its code, its labels come from data). An edit of the kicker's words in the
// file patches that one literal; a move and an edit of computed words are reported and the
// source stays byte for byte; a tampered file is refused and nothing is written; a file
// without a trace imports as before; a slide carried whole and moved in the file keeps its
// place.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { exportPptx, planImport, PptxImportError, type SlidePage, type SlideRenderer } from "../cli";
import { applyPlan } from "../cli/import";
import { openZip, writeZip } from "../zip";
import { capturePage, layoutSignature, relayoutSvg, settled } from "../walk/capture";
import type { Capture } from "../walk/types";
import { findLiterals, markOf, type Literal } from "./tsx";

const PNG = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGP4z8DAwMDAxMDAwMDAAAANHQEDasKb6QAAAABJRU5ErkJggg=="), (c) => c.charCodeAt(0));
const STATS_FILE = "slides/02-stats.tsx";
const PLUGIN = `import { Plugin } from "@liebstoeckel/engine";
export default () => <Plugin id="poll" props={{ question: "Which?" }} />;
`;

let root: string;
let cap: Capture;
let STATS: string;
let lits: Literal[];
beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "lst-pptx-trace-"));
  cap = await Bun.file(join(import.meta.dir, "../walk/fixtures/visx-showcase-02.json")).json();
  STATS = await Bun.file(join(import.meta.dir, "../../../../presentations/visx-showcase/slides/02-stats.tsx")).text();
  lits = await findLiterals(STATS, STATS_FILE);
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

function deck(name: string): string {
  const dir = join(root, name);
  mkdirSync(join(dir, "slides"), { recursive: true });
  writeFileSync(join(dir, "index.html"), '<!doctype html><html><head><title>t</title></head><body data-brand="liebstoeckel"><div id="root"></div><script type="module" src="./main.tsx"></script></body></html>');
  writeFileSync(join(dir, "main.tsx"), `import { createRoot } from "react-dom/client";\nimport { Present } from "@liebstoeckel/engine";\nimport S0 from "./slides/01-poll";\nimport S1 from "./slides/02-stats";\ncreateRoot(document.getElementById("root")!).render(<Present title="Stats" brands={["liebstoeckel"]} slides={[S0, S1]} />);\n`);
  writeFileSync(join(dir, "slides", "01-poll.tsx"), PLUGIN);
  writeFileSync(join(dir, STATS_FILE), STATS);
  return dir;
}

/** The capture with each text node that is a literal's words marked as the marked build
 *  would mark it, or with the words of `now`'s literals in place of the export's. */
function shown(marked: boolean, now: readonly Literal[] = lits): Capture {
  const out = structuredClone(cap);
  for (const x of out.inline) {
    if (x.kind !== "text") continue;
    const l = lits.find((y) => y.value === x.segs.map((s) => s.text).join(""));
    if (!l || !x.segs[0]) continue;
    if (marked) x.segs[0].text = markOf(l.n) + x.segs[0].text;
    else {
      x.segs[0].text = now[l.n]!.value;
      x.segs.length = 1;
    }
  }
  return out;
}

function page(c: Capture): SlidePage {
  return {
    async evaluate(fn) {
      if (fn === (capturePage as unknown)) return { ...c, origin: { x: 0, y: 0 }, k: 1 } as never;
      if (fn === (settled as unknown)) return true as never;
      if (fn === (layoutSignature as unknown)) return "still" as never;
      if (fn === (relayoutSvg as unknown)) return 0 as never;
      return true as never;
    },
    screenshot: async () => PNG,
    wait: async () => {},
    advance: async () => {},
  };
}

/** The builds are stood in for: the marked one is `MARKED`, a patched one the patched source. */
const build = async (_dir: string, overrides: ReadonlyMap<string, string>) => {
  const text = [...overrides.values()][0]!;
  return text.includes(markOf(0)) ? "MARKED" : `PATCHED${text}`;
};

function renderer(): SlideRenderer & { htmls: string[] } {
  const htmls: string[] = [];
  return {
    htmls,
    count: async () => 0,
    async render(requests) {
      return new Map(requests.map((r) => [r.index, { ...(r.slide ? { slide: PNG } : {}), ...(r.backdrop ? { backdrop: PNG } : {}) }]));
    },
    async visit(indices, fn, o = {}) {
      htmls.push(o.html ?? "");
      const c = o.html === "MARKED" ? shown(true) : o.html?.startsWith("PATCHED") ? shown(false, await findLiterals(o.html.slice(7), STATS_FILE)) : cap;
      for (const i of indices) await fn(i, page(c));
    },
  };
}

const enc = new TextEncoder();
const dec = new TextDecoder();

/** The file with a part's text changed. */
function edited(bytes: Uint8Array, name: string, change: (xml: string) => string): Uint8Array {
  const zip = openZip(bytes);
  if (!zip.names.includes(name)) throw new Error(`no ${name}`);
  return writeZip(zip.names.map((n) => ({ name: n, data: n === name ? enc.encode(change(dec.decode(zip.read(n)))) : zip.read(n) })));
}

async function exported(name: string) {
  const dir = deck(name);
  const file = join(root, `${name}.pptx`);
  // The fake page draws no slide, so the walk's plan alone (no rules, no self-check).
  const { bytes, report } = await exportPptx({ dir, out: file, renderer: renderer(), markedBuild: build, walk: { loop: null } });
  return { dir, file, bytes, report };
}

const KICKER = "By the numbers · Q2";
const kickerLit = () => lits.find((l) => l.value === KICKER)!;

describe("a drawn slide's words back into its code", () => {
  test("the export keeps the trace: the kicker and the title trace to their literals", async () => {
    const { bytes, report } = await exported("traced");
    expect(report.slides[1]!.became).toBe("drawn");
    const manifest = dec.decode(openZip(bytes).read("customXml/item1.xml"));
    expect(manifest).toContain('<lst:trace version="1" tracer="tsx-literals">');
    expect(manifest).toContain(JSON.stringify(KICKER).replace(/"/g, "&quot;"));
  });

  test("a text edit of the kicker imports as a one-literal change", async () => {
    const { dir, file, bytes } = await exported("kicker");
    writeFileSync(file, edited(bytes, "ppt/slides/slide2.xml", (x) => x.replace("By the numbers", "By the figures")));
    const r = renderer();
    const plan = await planImport({ file, target: { kind: "update", dir }, deckcraft: null, renderer: r, build });
    const l = kickerLit();
    const after = plan.write.get(STATS_FILE) as string;
    expect(after).toBe(`${STATS.slice(0, l.start)}${STATS.slice(l.start, l.end).replace("By the numbers", "By the figures")}${STATS.slice(l.end)}`);
    expect([...plan.write.keys()]).toEqual([STATS_FILE]);
    expect(plan.slides.map((s) => s.change)).toEqual(["keep", "change"]);
    expect(plan.report.findings).toEqual([{ slide: 2, item: expect.stringMatching(/^walk\./), kind: "text-patched", source: { file: STATS_FILE, line: STATS.slice(0, l.start).split("\n").length }, next: expect.any(String) }]);
    // The patched deck was built and the slide looked at.
    expect(r.htmls.some((h) => h.startsWith("PATCHED"))).toBe(true);
    applyPlan(plan, dir);
    expect(readFileSync(join(dir, STATS_FILE), "utf8")).toBe(after);
  });

  test("a move and an edit of computed words are reported by id, the source byte for byte", async () => {
    const { dir, file, bytes } = await exported("moved");
    writeFileSync(
      file,
      edited(bytes, "ppt/slides/slide2.xml", (x) => {
        // The first label (data, not a literal) gets new words, and the first item moves.
        const y = x.replace(/Monthly active/i, "Daily active");
        return y.replace(/(name="lst:02-stats\/walk\.[^"]*"[\s\S]*?)<a:off x="(\d+)"/, (_m, a: string, v: string) => `${a}<a:off x="${Number(v) + 127000}"`);
      }),
    );
    const plan = await planImport({ file, target: { kind: "update", dir }, deckcraft: null, renderer: renderer(), build });
    expect(plan.write.size).toBe(0);
    const kinds = plan.report.findings!.map((f) => f.kind);
    expect(kinds).toContain("moved");
    expect(kinds).toContain("text-computed");
    expect(plan.report.findings!.every((f) => f.slide === 2 && /^walk\./.test(f.item) && f.next.length > 0)).toBe(true);
    expect(readFileSync(join(dir, STATS_FILE), "utf8")).toBe(STATS);
  });

  test("without Chromium the edit is reported as patch_unverified and the source kept", async () => {
    const { dir, file, bytes } = await exported("nochrome");
    writeFileSync(file, edited(bytes, "ppt/slides/slide2.xml", (x) => x.replace("By the numbers", "By the figures")));
    const plan = await planImport({ file, target: { kind: "update", dir }, deckcraft: null, renderer: null });
    expect(plan.write.size).toBe(0);
    expect(plan.report.findings).toEqual([expect.objectContaining({ kind: "text-reverted", check: "patch_unverified" })]);
  });

  test("a tampered source or trace in the file is refused, and nothing is written", async () => {
    const { dir, file, bytes } = await exported("tampered");
    const tamper = async (change: (xml: string) => string, reason: string) => {
      writeFileSync(file, edited(edited(bytes, "ppt/slides/slide2.xml", (x) => x.replace("By the numbers", "By the figures")), "customXml/item1.xml", change));
      const err = await planImport({ file, target: { kind: "update", dir }, deckcraft: null, renderer: renderer(), build }).then(() => null, (e) => e);
      expect(err).toBeInstanceOf(PptxImportError);
      expect((err as PptxImportError).code).toBe("pptx_trace_mismatch");
      expect((err as PptxImportError).details).toEqual({ slide: "02-stats", reason });
    };
    // The carried source swapped for other code, its hash kept.
    await tamper((x) => x.replace("export default function Stats()", "globalThis.x = 1; export default function Stats()"), "source-hash");
    // A literal moved in the trace.
    await tamper((x) => x.replace(/(<lst:lit n="0" kind="[^"]+" start=")(\d+)/, (_m, a: string, v: string) => `${a}${Number(v) + 1}`), "literals");
    // A stretch naming a literal the source does not have.
    await tamper((x) => x.replace(/segs="(\d+),(\d+),(\d+)"/, 'segs="$1,$2,999"'), "literal-index");
    // A source outside the deck.
    await tamper((x) => x.replace(`file="${STATS_FILE}"`, 'file="../../etc/passwd"'), "path");
    expect(readFileSync(join(dir, STATS_FILE), "utf8")).toBe(STATS);
  });

  test("an untouched file writes nothing; a file without a trace imports as before", async () => {
    const { dir, file, bytes } = await exported("old");
    const same = await planImport({ file, target: { kind: "update", dir }, deckcraft: null, renderer: renderer(), build });
    expect(same.write.size).toBe(0);
    expect(same.report.findings ?? []).toEqual([]);
    const old = edited(edited(bytes, "ppt/slides/slide2.xml", (x) => x.replace("By the numbers", "By the figures")), "customXml/item1.xml", (x) => x.replace(/<lst:trace [\s\S]*?<\/lst:trace>/, ""));
    writeFileSync(file, old);
    const plan = await planImport({ file, target: { kind: "update", dir }, deckcraft: null, renderer: renderer(), build });
    expect(plan.write.size).toBe(0);
    expect(plan.report.findings).toBeUndefined();
    expect(plan.report.warnings.find((w) => w.code === "dropped" && w.slide === 2)?.message).toContain("were not taken");
    // A trace of a later version: the same, and said.
    writeFileSync(file, edited(edited(bytes, "ppt/slides/slide2.xml", (x) => x.replace("By the numbers", "By the figures")), "customXml/item1.xml", (x) => x.replace('<lst:trace version="1"', '<lst:trace version="9"')));
    const later = await planImport({ file, target: { kind: "update", dir }, deckcraft: null, renderer: renderer(), build });
    expect(later.write.size).toBe(0);
    expect(later.report.warnings.find((w) => w.code === "dropped" && w.slide === 2)?.message).toContain("version");
  });
});

describe("a slide carried whole, moved in the file", () => {
  test("comes back at its moved place, not at the corner", async () => {
    const { dir, file, bytes } = await exported("picture");
    const x0 = 9525 * 100;
    const y0 = 9525 * 50;
    writeFileSync(file, edited(bytes, "ppt/slides/slide1.xml", (x) => x.replace(/(name="lst:01-poll\/carried"[\s\S]*?)<a:off x="0" y="0"\/>/, `$1<a:off x="${x0}" y="${y0}"/>`)));
    const plan = await planImport({ file, target: { kind: "update", dir }, deckcraft: null, renderer: renderer(), build });
    const text = plan.write.get("slides/01-poll.tsx") as string;
    expect(text).toBeDefined();
    expect(plan.report.slides[0]!.carried[0]!.reason).toBe("edited-carried-flattened");
    // The picture stands where the file moved it: 100 px in, 50 px down.
    expect(text).toContain('id: "picture", kind: "image", x: 100, y: 50, w: 1280, h: 720');
  });
});
