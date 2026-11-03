import { describe, expect, test } from "bun:test";
import { MemoryFiles } from "./files.ts";
import { entryFromHtml, importSpecifiers, parseImports, parseSlideIdentifiers, readSlideItem, slideArray, slideMap } from "./slides.ts";

const ENTRY = `
import { StrictMode } from "react";
import { Present } from "@liebstoeckel/engine";
import Title from "./slides/01-title.mdx";
import Agenda from "./slides/02-agenda.mdx";
import Closing, { notes } from "./slides/03-closing";
import { Travel as Trip } from "./slides/06-travel";

createRoot(document.getElementById("root")!).render(
  <Present slides={[Title, Agenda, Closing, Trip]} />,
);
`;

/** A deck in memory under /deck. */
function deck(files: Record<string, string>): MemoryFiles {
  const m = new MemoryFiles();
  for (const [path, text] of Object.entries(files)) m.write(`/deck/${path}`, text);
  return m;
}

const HTML = '<!doctype html><html><body><div id="root"></div><script type="module" src="./main.tsx"></script></body></html>';

describe("parseImports", () => {
  test("default, default+named, and aliased named imports", () => {
    const map = parseImports(ENTRY);
    expect(map.get("Title")).toBe("./slides/01-title.mdx");
    expect(map.get("Closing")).toBe("./slides/03-closing");
    expect(map.get("notes")).toBe("./slides/03-closing");
    expect(map.get("Trip")).toBe("./slides/06-travel");
    expect(map.get("Present")).toBe("@liebstoeckel/engine");
  });

  test("import * as x resolves like a default import", () => {
    const map = parseImports('import Intro from "./slides/01-intro";\nimport * as catBreeds from "./slides/02-cat-breeds";\n');
    expect(map.get("Intro")).toBe("./slides/01-intro");
    expect(map.get("catBreeds")).toBe("./slides/02-cat-breeds");
  });

  test("statements without semicolons, on one line and across lines", () => {
    const map = parseImports('import A from "./a" import B from "./b"\nimport {\n  C,\n  D as E,\n} from "./c"');
    expect([...map.entries()]).toEqual([
      ["A", "./a"],
      ["B", "./b"],
      ["C", "./c"],
      ["E", "./c"],
    ]);
  });
});

describe("importSpecifiers", () => {
  test("static, re-export, side-effect and dynamic imports", () => {
    const src = `import X from "./x";
export { y } from './y';
export * from "./z";
import "./style.css";
const lazy = import("./lazy");
import json from "./data.json" with { type: "json" };
const meta = import.meta.hot;
export const nope = "./not-an-import";`;
    expect(importSpecifiers(src).sort()).toEqual(["./data.json", "./lazy", "./style.css", "./x", "./y", "./z"]);
  });

  test("MDX import lines", () => {
    expect(importSpecifiers('import { BarChart } from "../charts/BarChart";\n\n# Revenue\n\nWe don\'t import from "./prose".\n\n<BarChart />')).toEqual(["../charts/BarChart", "./prose"]);
  });

  test("hostile sources stay linear", () => {
    const big = 512 * 1024;
    const cases = [
      "import ".repeat(big / 7),
      `import ${" ".repeat(big)}`,
      `import ${"a ".repeat(big / 2)}`,
      `${"import {".repeat(big / 8)}`,
      `export * as x from ${"'".repeat(big / 2)}`,
      `import x from "${"a".repeat(big)}`,
    ];
    for (const src of cases) {
      const t = performance.now();
      importSpecifiers(src);
      parseImports(src);
      expect(performance.now() - t).toBeLessThan(500);
    }
  });
});

describe("parseSlideIdentifiers", () => {
  test("ordered identifiers from the JSX prop", () => {
    expect(parseSlideIdentifiers(ENTRY)).toEqual(["Title", "Agenda", "Closing", "Trip"]);
  });

  test("non-identifier items become empty holes; missing array is null", () => {
    expect(parseSlideIdentifiers("render({ slides: [A, wrap(B), C] })")).toEqual(["A", "", "C"]);
    expect(parseSlideIdentifiers("nothing here")).toBeNull();
  });

  test("nested brackets inside the array do not truncate the scan", () => {
    expect(parseSlideIdentifiers("slides={[A, B]} other={[1,2]}")).toEqual(["A", "B"]);
  });

  test("a comma inside an inline element's props is one hole, not two", () => {
    expect(parseSlideIdentifiers('slides={[Intro, <Section title="a, b" />, Body, End]}')).toEqual(["Intro", "", "Body", "End"]);
    expect(parseSlideIdentifiers("slides={[Intro, <Foo a={[1,2]} />, End]}")).toEqual(["Intro", "", "End"]);
    expect(parseSlideIdentifiers("slides={[A, () => <X a={1} b={2} />, B]}")).toEqual(["A", "", "B"]);
  });

  test("comments inside the array add no holes", () => {
    expect(parseSlideIdentifiers("slides={[Intro, // remove Old, later\n Body, End]}")).toEqual(["Intro", "Body", "End"]);
    expect(parseSlideIdentifiers("slides={[Intro, /* Old, Older */ Body]}")).toEqual(["Intro", "Body"]);
  });

  test("brackets and commas inside string literals are ignored", () => {
    expect(parseSlideIdentifiers(`slides={[A, wrap("x,]"), B]}`)).toEqual(["A", "", "B"]);
  });

  test("brandSlides or other props ending in slides are not the array", () => {
    expect(parseSlideIdentifiers("<Present extraslides={[X]} slides={[A]} />")).toEqual(["A"]);
  });
});

describe("slideArray", () => {
  test("every item with its place in the source, comments and formatting untouched", () => {
    const src = "slides={[\n  Intro, // first\n  /* old */ Body,\n  { slide: Extra, skip: true },\n  <X a={[1, 2]} />,\n]}";
    const a = slideArray(src)!;
    expect(a.items.map((i) => src.slice(i.from, i.to))).toEqual(["Intro", "Body", "{ slide: Extra, skip: true }", "<X a={[1, 2]} />"]);
    expect(a.items.map((i) => [i.ident, i.skip])).toEqual([["Intro", false], ["Body", false], ["Extra", true], [null, false]]);
    expect(src.slice(a.from, a.to).startsWith("\n  Intro")).toBe(true);
    expect(src[a.to]).toBe("]");
  });

  test("the skip wrapper in either key order; skip: false is shown", () => {
    expect(readSlideItem("{ skip: true, slide: A }")).toEqual({ ident: "A", skip: true });
    expect(readSlideItem("{slide:A,skip:false,}")).toEqual({ ident: "A", skip: false });
    expect(readSlideItem("{ slide: A, skip: true, notes: 1 }")).toBeNull();
    expect(readSlideItem("wrap(A)")).toBeNull();
  });

  test("a skipped slide counts as its identifier", () => {
    expect(parseSlideIdentifiers("slides={[A, { slide: B, skip: true }, C]}")).toEqual(["A", "B", "C"]);
  });

  test("an empty array has no items", () => {
    expect(slideArray("slides={[]}")!.items).toEqual([]);
    expect(slideArray("slides={[ , ]}")!.items).toEqual([]);
  });
});

describe("entryFromHtml", () => {
  test("the module script's local src", () => {
    expect(entryFromHtml(HTML)).toBe("main.tsx");
    expect(entryFromHtml('<script src="/src/main.tsx" type="module"></script>')).toBe("src/main.tsx");
    expect(entryFromHtml('<script src="x.js"></script><script type="module" src="./app.tsx"></script>')).toBe("app.tsx");
  });

  test("none, or one from elsewhere", () => {
    expect(entryFromHtml("<html></html>")).toBeNull();
    expect(entryFromHtml('<script type="module" src="https://cdn.example/x.js"></script>')).toBeNull();
    expect(entryFromHtml('<script type="module" src="//cdn.example/x.js"></script>')).toBeNull();
  });
});

describe("slideMap", () => {
  const base = {
    "index.html": HTML,
    "main.tsx": `import { Present } from "@liebstoeckel/engine";
import Title from "./slides/01-title.mdx";
import { Revenue } from "./slides/02-revenue";
import * as costs from "./slides/03-costs";
import Gone from "./slides/09-gone";
const extra = [1, 2].map((n) => <p>{n}</p>);
createRoot(document.getElementById("root")!).render(<Present slides={[Title, Revenue, costs, <p>inline</p>, ...extra, Gone]} />);`,
    "slides/01-title.mdx": "# Title",
    "slides/02-revenue.tsx": 'import { BarChart } from "../charts/BarChart";\nimport data from "../data/revenue.json";\nexport function Revenue() { return <BarChart data={data} />; }',
    "slides/03-costs.tsx": 'import BarChart from "../charts/BarChart.tsx";\nimport "./costs.css";\nexport default () => <BarChart />;',
    "slides/costs.css": ".x{}",
    "charts/BarChart.tsx": 'import { scale } from "./scale";\nimport { Bar } from "@visx/shape";\nexport function BarChart() { return null; }\nexport default BarChart;',
    "charts/scale/index.ts": "export const scale = 1;",
    "data/revenue.json": "[]",
  };

  test("default, named and namespace imports; inline and spread slides give null", () => {
    const map = slideMap(deck(base), "/deck");
    expect(map?.entry).toBe("main.tsx");
    expect(map?.slides.map((s) => s.file)).toEqual(["slides/01-title.mdx", "slides/02-revenue.tsx", "slides/03-costs.tsx", null, null, null]);
  });

  test("the files a slide uses, all the way down; a shared component maps to every slide that imports it", () => {
    const map = slideMap(deck(base), "/deck")!;
    expect(map.slides[0]!.uses).toEqual([]);
    expect(map.slides[1]!.uses).toEqual(["charts/BarChart.tsx", "charts/scale/index.ts", "data/revenue.json"]);
    expect(map.slides[2]!.uses).toEqual(["charts/BarChart.tsx", "charts/scale/index.ts", "slides/costs.css"]);
    const users = map.slides.filter((s) => s.uses.includes("charts/BarChart.tsx")).map((s) => s.index);
    expect(users).toEqual([1, 2]);
  });

  test("nothing outside the deck, and no packages", () => {
    const files = deck({ ...base, "slides/01-title.mdx": 'import X from "../../outside";\nimport Y from "../node_modules/pkg/index.js";\n# t' });
    files.write("/outside.tsx", "export default 1");
    files.write("/deck/node_modules/pkg/index.js", "export default 1");
    expect(slideMap(files, "/deck")!.slides[0]!.uses).toEqual([]);
  });

  test("an import cycle ends", () => {
    const files = deck({ ...base, "charts/scale/index.ts": 'import "../BarChart";\nexport const scale = 1;' });
    expect(slideMap(files, "/deck")!.slides[1]!.uses).toEqual(["charts/BarChart.tsx", "charts/scale/index.ts", "data/revenue.json"]);
  });

  test("no index.html, no entry or no slides array: null", () => {
    expect(slideMap(deck({ "main.tsx": base["main.tsx"] }), "/deck")).toBeNull();
    expect(slideMap(deck({ "index.html": "<html></html>", "main.tsx": base["main.tsx"] }), "/deck")).toBeNull();
    expect(slideMap(deck({ "index.html": HTML, "main.tsx": "export {}" }), "/deck")).toBeNull();
  });

  test("a deck at the root of the tree", () => {
    const m = new MemoryFiles();
    for (const [p, t] of Object.entries(base)) m.write(`/${p}`, t);
    expect(slideMap(m, "/")?.slides[1]?.file).toBe("slides/02-revenue.tsx");
  });
});
