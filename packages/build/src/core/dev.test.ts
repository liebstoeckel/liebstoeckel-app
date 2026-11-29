// The dev core's stylesheet lane: change() answers with the module messages before
// any stylesheet work, the next edit does not wait for a stylesheet still being
// generated, and a stylesheet is regenerated only when one of its files changed or
// Tailwind's output did.
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { esbuild as native } from "../esbuild-native.ts";
import { deckTree } from "../profile.ts";
import { DevCore, type DevMessage } from "./dev.ts";
import type { Esbuild } from "./esbuild.ts";

const TMP = resolve(import.meta.dir, "../../.test-tmp");
mkdirSync(TMP, { recursive: true });
const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

const SLIDE = (body: string) => `export default function Slide() {\n  return <div className="p-4">${body}</div>;\n}\n`;

/** A tiny deck on disk inside the repository, so Tailwind and React resolve. */
function deck(): string {
  const dir = mkdtempSync(join(TMP, "lane-"));
  dirs.push(dir);
  const files: Record<string, string> = {
    "package.json": JSON.stringify({ name: "lane", private: true, type: "module" }),
    "index.html": '<!doctype html><html><head><link rel="stylesheet" href="./styles.css"></head><body><div id="root"></div><script type="module" src="./main.tsx"></script></body></html>',
    "main.tsx": 'import Slide from "./slide.tsx";\nexport const slides = [Slide];\nimport.meta.hot.accept();\n',
    "slide.tsx": SLIDE("Hello"),
    "styles.css": '@import "tailwindcss";\n.deck { color: red; }\n',
  };
  for (const [rel, text] of Object.entries(files)) writeFileSync(join(dir, rel), text);
  return dir;
}

interface Rig {
  dir: string;
  core: DevCore;
  styles: DevMessage[][];
  /** esbuild passes over a stylesheet so far */
  cssBuilds(): number;
  /** hold every stylesheet pass until `release` */
  hold(): void;
  release(): void;
  started(): number;
  edit(rel: string, text: string): string;
}

async function rig(): Promise<Rig> {
  const dir = deck();
  const tree = deckTree(dir);
  const html = tree.disk.virtual(join(dir, "index.html"))!;
  let builds = 0;
  let started = 0;
  let gate: Promise<void> | null = null;
  let open: () => void = () => {};
  const esbuild: Esbuild = {
    ...native,
    async build(options) {
      const css = (options.entryPoints as string[]).some((e) => e.endsWith(".css"));
      if (css) {
        started++;
        if (gate) await gate;
      }
      const result = await native.build(options as Parameters<typeof native.build>[0]);
      if (css) builds++;
      return result as never;
    },
  } as Esbuild;
  const styles: DevMessage[][] = [];
  const core = new DevCore({ esbuild, files: tree.files, html, base: "", resolver: tree.resolver, deps: { imports: {}, css: [], candidates: [] }, onStyles: (m) => styles.push(m) });
  await core.ready();
  // What a page does on load: the entry, the slide and the stylesheet.
  const main = tree.disk.virtual(join(dir, "main.tsx"))!;
  const slide = tree.disk.virtual(join(dir, "slide.tsx"))!;
  const css = tree.disk.virtual(join(dir, "styles.css"))!;
  core.url(main);
  core.url(slide);
  const q = (s: string) => new URLSearchParams(s);
  expect((await core.serve(`/@fs${encodeURI(main)}`, q("v=0"))).status).toBe(200);
  expect((await core.serve(`/@fs${encodeURI(slide)}`, q("v=0"))).status).toBe(200);
  core.cssUrl(css);
  expect((await core.serve(`/@fs${encodeURI(css)}`, q("css"))).status).toBe(200);
  return {
    dir,
    core,
    styles,
    cssBuilds: () => builds,
    started: () => started,
    hold() {
      gate = new Promise((r) => (open = r));
    },
    release() {
      gate = null;
      open();
    },
    edit(rel, text) {
      writeFileSync(join(dir, rel), text);
      return tree.disk.virtual(join(dir, rel))!;
    },
  };
}

const types = (ms: DevMessage[]) => ms.map((m) => m.type);
const cssText = (batches: DevMessage[][]) =>
  batches
    .flat()
    .filter((m): m is Extract<DevMessage, { type: "css" }> => m.type === "css")
    .map((m) => m.text)
    .join("\n");

describe("the stylesheet lane", () => {
  let r: Rig;
  beforeEach(async () => {
    r = await rig();
  });

  test("change() answers with the module update before the stylesheet is generated", async () => {
    const before = r.cssBuilds();
    r.hold();
    const messages = await r.core.change([r.edit("slide.tsx", SLIDE('<span className="underline">Hello</span>'))]);
    expect(types(messages)).toEqual(["update"]);
    expect(r.core.stylesPending).toBe(true);
    expect(r.cssBuilds()).toBe(before);
    expect(r.styles).toEqual([]);
    r.release();
    await r.core.settled();
    expect(r.cssBuilds()).toBe(before + 1);
    expect(cssText(r.styles)).toContain(".underline");
    // The `ok` for the edit came after the stylesheet, from the lane.
    expect(r.styles.flat().map((m) => m.type)).toEqual(["ok", "css"]);
  });

  test("the next edit does not wait for a stylesheet still being generated", async () => {
    r.hold();
    await r.core.change([r.edit("slide.tsx", SLIDE('<span className="underline">Hello</span>'))]);
    // Let the lane start its pass and stop at the held esbuild call.
    for (let i = 0; i < 50 && r.started() === 0; i++) await Bun.sleep(5);
    const startedBefore = r.started();
    expect(startedBefore).toBeGreaterThan(0);
    const next = await r.core.change([r.edit("slide.tsx", SLIDE('<span className="underline">Hello again</span>'))]);
    expect(types(next)).toEqual(["update"]);
    r.release();
    await r.core.settled();
    expect(cssText(r.styles)).toContain(".underline");
  });

  test("a text edit with no new utility runs no stylesheet pass and answers ok at once", async () => {
    const before = r.cssBuilds();
    const messages = await r.core.change([r.edit("slide.tsx", SLIDE("Hello, a few new words here"))]);
    expect(r.core.stylesPending).toBe(false);
    await r.core.settled();
    expect(types(messages)).toEqual(["ok", "update"]);
    expect(r.cssBuilds()).toBe(before);
    expect(r.styles).toEqual([]);
  });

  test("a new utility runs one, and only once", async () => {
    const before = r.cssBuilds();
    await r.core.change([r.edit("slide.tsx", SLIDE('<b className="grid-cols-7">Hello</b>'))]);
    await r.core.settled();
    expect(r.cssBuilds()).toBe(before + 1);
    expect(cssText(r.styles)).toContain(".grid-cols-7");
    // The same utility again, in another sentence: nothing new for Tailwind.
    await r.core.change([r.edit("slide.tsx", SLIDE('<b className="grid-cols-7">Hello there</b>'))]);
    await r.core.settled();
    expect(r.cssBuilds()).toBe(before + 1);
  });

  test("an edited stylesheet is regenerated", async () => {
    const before = r.cssBuilds();
    const messages = await r.core.change([r.edit("styles.css", '@import "tailwindcss";\n.deck { color: blue; }\n')]);
    expect(messages).toEqual([]);
    await r.core.settled();
    expect(r.cssBuilds()).toBe(before + 1);
    expect(cssText(r.styles)).toContain("blue");
  });

  test("a broken stylesheet is reported by the lane, and a module edit in the same change never says ok first", async () => {
    const messages = await r.core.change([
      r.edit("slide.tsx", SLIDE("Hello, still fine")),
      r.edit("styles.css", '@import "tailwindcss";\n@import "./missing.css";\n'),
    ]);
    expect(types(messages)).toEqual(["update"]);
    await r.core.settled();
    const statuses = r.styles.flat().filter((m) => m.type === "ok" || m.type === "error");
    expect(statuses.map((m) => m.type)).toEqual(["error"]);
    expect(JSON.stringify(statuses[0])).toContain("missing.css");
    // Fixing it clears it.
    await r.core.change([r.edit("styles.css", '@import "tailwindcss";\n.deck { color: green; }\n')]);
    await r.core.settled();
    expect(types(r.styles.at(-1)!)).toEqual(["ok", "css"]);
  });

  test("a broken module reports at once, before the lane", async () => {
    const messages = await r.core.change([r.edit("slide.tsx", "export default function Slide() {\n  return <div>\n}\n")]);
    expect(types(messages)).toEqual(["error"]);
    await r.core.settled();
    expect(r.styles).toEqual([]);
  });
});

describe("a removed module", () => {
  let r: Rig;
  beforeEach(async () => {
    r = await rig();
  });

  test("its own problems go, its importer names the missing import, and it clears once the file is back", async () => {
    // Broken first, so it has problems of its own to leave behind.
    await r.core.change([r.edit("slide.tsx", "export default function Slide() {\n  return <div>\n}\n")]);
    expect(r.core.problems().some((m) => m.file?.endsWith("/slide.tsx"))).toBe(true);
    const slide = r.edit("slide.tsx", "");
    unlinkSync(join(r.dir, "slide.tsx"));
    const removed = await r.core.change([slide]);
    expect(types(removed)).toContain("error");
    const problems = r.core.problems();
    expect(problems.some((m) => m.file?.endsWith("/slide.tsx"))).toBe(false);
    const missing = problems.find((m) => m.file?.endsWith("/main.tsx"));
    expect(missing?.text).toContain("./slide.tsx");
    expect(missing?.line).toBe(1);
    // The file comes back: the importer is tried again, and nothing is left.
    const back = await r.core.change([r.edit("slide.tsx", SLIDE("Back"))]);
    await r.core.settled();
    expect(r.core.problems()).toEqual([]);
    expect(types(back)).toContain("ok");
  });
});

describe("a picture replaced under the same name", () => {
  let r: Rig;
  beforeEach(async () => {
    r = await rig();
  });

  test("its URL takes a new number, the slide importing it is updated, and the new bytes are served", async () => {
    const pic = r.edit("photo.png", "first");
    // The slide shows the picture: served with the URL its import gives.
    const slide = r.edit("slide.tsx", 'import photo from "./photo.png";\nexport default function Slide() {\n  return <img src={photo} alt="" />;\n}\n');
    await r.core.change([slide]);
    const first = await r.core.serve(`/@fs${encodeURI(slide)}`, new URLSearchParams("v=1"));
    const url1 = /"(\/@fs[^"]*photo\.png[^"]*)"/.exec(String(first.body))?.[1];
    expect(url1).toBe(`/@fs${encodeURI(pic)}`);
    expect(new TextDecoder().decode((await r.core.serve(url1!, new URLSearchParams())).body as Uint8Array)).toBe("first");
    // Other bytes at the same path: the slide moves on to a new version, which names the picture anew.
    r.edit("photo.png", "second");
    const messages = await r.core.change([pic]);
    expect(types(messages)).toContain("update");
    const v = r.core.version(slide);
    const next = await r.core.serve(`/@fs${encodeURI(slide)}`, new URLSearchParams(`v=${v}`));
    const url2 = /"(\/@fs[^"]*photo\.png[^"]*)"/.exec(String(next.body))?.[1];
    expect(url2).toBe(`/@fs${encodeURI(pic)}?v=1`);
    const [path2, query2] = url2!.split("?");
    expect(new TextDecoder().decode((await r.core.serve(path2!, new URLSearchParams(query2))).body as Uint8Array)).toBe("second");
    // A picture nothing imports changes nothing.
    expect(types(await r.core.change([r.edit("other.png", "x")]))).not.toContain("update");
  });
});

describe("stylesheets after a change", () => {
  let r: Rig;
  beforeEach(async () => {
    r = await rig();
  });
  const served = async (rel: string) => {
    const css = r.edit(rel, readFileSync(join(r.dir, rel), "utf8"));
    return String((await r.core.serve(`/@fs${encodeURI(css)}`, new URLSearchParams("css"))).body);
  };

  test("an edit to a Tailwind root that another stylesheet imports shows its new rules", async () => {
    // The page's stylesheet imports the deck's theme, which is the Tailwind root.
    r.edit("theme.css", '@import "tailwindcss";\n.brand { color: tomato; }\n');
    await r.core.change([r.edit("styles.css", '@import "./theme.css";\n.deck { margin: 0; }\n')]);
    await r.core.settled();
    expect(cssText(r.styles)).toContain("tomato");
    r.styles.length = 0;
    await r.core.change([r.edit("theme.css", '@import "tailwindcss";\n.brand { color: blue; }\n')]);
    await r.core.settled();
    const text = cssText(r.styles);
    expect(text).toContain("blue");
    expect(text).not.toContain("tomato");
  });

  test("a stylesheet the imported root pulls in is followed too", async () => {
    r.edit("colors.css", ".brand { color: tomato; }\n");
    r.edit("theme.css", '@import "tailwindcss";\n@import "./colors.css";\n');
    await r.core.change([r.edit("styles.css", '@import "./theme.css";\n')]);
    await r.core.settled();
    expect(cssText(r.styles)).toContain("tomato");
    r.styles.length = 0;
    await r.core.change([r.edit("colors.css", ".brand { color: blue; }\n")]);
    await r.core.settled();
    expect(cssText(r.styles)).toContain("blue");
  });

  test("a change that reloads and adds a utility serves the new stylesheet on the first load", async () => {
    const html = readFileSync(join(r.dir, "index.html"), "utf8");
    const messages = await r.core.change([r.edit("index.html", html.replace("<body>", "<body><!-- moved -->")), r.edit("slide.tsx", SLIDE('<b className="grid-cols-9">Hello</b>'))]);
    expect(types(messages)).toContain("reload");
    expect(await served("styles.css")).toContain(".grid-cols-9");
  });

  test("a stylesheet edited in a change that reloads is served fresh", async () => {
    const html = readFileSync(join(r.dir, "index.html"), "utf8");
    await r.core.change([r.edit("index.html", html.replace("<body>", "<body><!-- moved -->")), r.edit("styles.css", '@import "tailwindcss";\n.deck { color: purple; }\n')]);
    expect(await served("styles.css")).toContain("purple");
  });
});

describe("the problems listed", () => {
  let r: Rig;
  beforeEach(async () => {
    r = await rig();
  });

  test("a module's error is not listed once nothing imports it", async () => {
    await r.core.change([r.edit("slide.tsx", "export default function Slide() {\n  return <div>\n}\n")]);
    expect(r.core.problems().some((m) => m.file?.endsWith("/slide.tsx"))).toBe(true);
    const messages = await r.core.change([r.edit("main.tsx", "export const slides = [];\nimport.meta.hot.accept();\n")]);
    expect(r.core.problems()).toEqual([]);
    expect(types(messages)).toContain("ok");
    // Imported again, it is listed again.
    const back = await r.core.change([r.edit("main.tsx", 'import Slide from "./slide.tsx";\nexport const slides = [Slide];\nimport.meta.hot.accept();\n')]);
    expect(types(back)).toContain("error");
    expect(r.core.problems().some((m) => m.file?.endsWith("/slide.tsx"))).toBe(true);
  });

  test("a stylesheet's error is not listed once nothing imports or links it", async () => {
    const extra = r.edit("extra.css", '@import "./missing.css";\n');
    await r.core.change([r.edit("slide.tsx", 'import "./extra.css";\n' + SLIDE("Hello"))]);
    // The page loads the stylesheet the slide imports now, and it fails.
    expect((await r.core.serve(`/@fs${encodeURI(extra)}`, new URLSearchParams("css"))).status).toBe(500);
    expect(r.core.problems().some((m) => m.text.includes("missing.css"))).toBe(true);
    await r.core.change([r.edit("slide.tsx", SLIDE("Hello"))]);
    expect(r.core.problems()).toEqual([]);
  });

});


describe("edit markers", () => {
  const served = async (editStamps: boolean) => {
    const dir = deck();
    const tree = deckTree(dir);
    const html = tree.disk.virtual(join(dir, "index.html"))!;
    const core = new DevCore({ esbuild: native as Esbuild, files: tree.files, html, base: "", resolver: tree.resolver, deps: { imports: {}, css: [], candidates: [] }, editStamps });
    await core.ready();
    const main = tree.disk.virtual(join(dir, "main.tsx"))!;
    const slide = tree.disk.virtual(join(dir, "slide.tsx"))!;
    core.url(main);
    core.url(slide);
    const text = async (p: string) => String((await core.serve(`/@fs${encodeURI(p)}`, new URLSearchParams("v=0"))).body);
    return { main: await text(main), slide: await text(slide) };
  };
  test("a preview that edits asks the layouts for them where the deck's entry starts, and only there", async () => {
    const on = await served(true);
    expect(on.main.split("\n")[0]).toContain("globalThis.__lstEditMarks = true;");
    expect(on.slide).not.toContain("__lstEditMarks");
    const off = await served(false);
    expect(off.main).not.toContain("__lstEditMarks");
  });
});
