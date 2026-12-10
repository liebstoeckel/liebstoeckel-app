import { describe, expect, test } from "bun:test";
import { esbuild } from "../esbuild-native.ts";
import { buildDeck, DeckBuildError } from "./build.ts";
import { MemoryFiles } from "./files.ts";
import { newLoadContext, loadModule } from "./load.ts";
import { compileMdx, mdxTextSpans } from "./mdx.ts";
import { Resolver } from "./resolve.ts";
import { hasStamps } from "./stamps.ts";

const SOURCE = "# Hello *deck*\n\nA code-first deck engine.\n\n- One\n- Two &amp; three\n\n```ts\nconst x = 1;\n```\n";

/** The stamp attributes in compiled MDX, in order. */
const stamps = (js: string, name: string) => [...js.matchAll(new RegExp(`"${name}": "([^"]*)"`, "g"))].map((m) => m[1]!);

describe("edit stamps", () => {
  test("text elements carry their text nodes' source ranges, blocks their own", async () => {
    const js = await compileMdx(SOURCE, { file: "slides/a.mdx" });
    const text = stamps(js, "data-lst-t");
    // "Hello " in the heading, then "deck" inside the emphasis.
    expect(text[0]).toBe(`slides/a.mdx|2,8,1`);
    expect(SOURCE.slice(2, 8)).toBe("Hello ");
    expect(text).toContain(`slides/a.mdx|9,13,1`);
    expect(SOURCE.slice(9, 13)).toBe("deck");
    // An entity is not verbatim: the text renders as "Two & three".
    const two = SOURCE.indexOf("Two");
    expect(text).toContain(`slides/a.mdx|${two},${two + "Two &amp; three".length},0`);
    const blocks = stamps(js, "data-lst-b");
    expect(blocks[0]).toBe("slides/a.mdx#0-14");
    expect(SOURCE.slice(0, 14)).toBe("# Hello *deck*");
    // Every list item from its marker to the end of its content.
    const items = stamps(js, "data-lst-i");
    expect(items.map((i) => { const [, r] = i.split("#"); const [a, b] = r!.split("-").map(Number); return SOURCE.slice(a, b); })).toEqual(["- One", "- Two &amp; three"]);
    // Code is never stamped.
    expect(js).not.toContain(`${SOURCE.indexOf("const")},`);
  });

  test("an empty list item an editor wrote (a no-break space) is stamped, so it can be typed into", async () => {
    const src = "- One\n- &nbsp;\n";
    const text = stamps(await compileMdx(src, { file: "slides/a.mdx" }), "data-lst-t");
    const at = src.indexOf("&nbsp;");
    expect(text).toContain(`slides/a.mdx|${at},${at + 6},0`);
  });

  test("no stamps unless asked", async () => {
    expect(hasStamps(await compileMdx(SOURCE))).toBe(false);
  });

  test("the loader stamps the deck's own MDX only when the host asks", async () => {
    const files = new MemoryFiles();
    files.write("/deck/slides/a.mdx", SOURCE);
    files.write("/node_modules/pkg/b.mdx", SOURCE);
    const ctx = newLoadContext(files, new Resolver(files), "development");
    ctx.deck = "/deck";
    const plain = await loadModule(ctx, "/deck/slides/a.mdx");
    expect(hasStamps(String(plain!.contents))).toBe(false);
    ctx.editStamps = true;
    const stamped = await loadModule(ctx, "/deck/slides/a.mdx");
    expect(String(stamped!.contents)).toContain('"data-lst-t": "slides/a.mdx|');
    const pkg = await loadModule(ctx, "/node_modules/pkg/b.mdx");
    expect(hasStamps(String(pkg!.contents))).toBe(false);
  });

  test("the single-file build refuses output that carries stamps", async () => {
    const files = new MemoryFiles();
    files.write("/deck/index.html", '<!doctype html><html><head></head><body><script type="module" src="./main.ts"></script></body></html>');
    files.write("/deck/main.ts", 'document.body.setAttribute("data-lst-t", "slides/a.mdx|0,1,1");\n');
    const err = await buildDeck({ files, esbuild, html: "/deck/index.html" }).catch((e) => e);
    expect(err).toBeInstanceOf(DeckBuildError);
    expect(String(err.message)).toContain("edit stamps");
    files.write("/deck/main.ts", 'document.body.setAttribute("data-lst-i", "slides/a.mdx#0-5");\n');
    expect(String((await buildDeck({ files, esbuild, html: "/deck/index.html" }).catch((e) => e)).message)).toContain("edit stamps");
    files.write("/deck/main.ts", 'document.body.textContent = "fine";\n');
    expect((await buildDeck({ files, esbuild, html: "/deck/index.html" })).html).toContain("fine");
  });

  test("a page asked for with stamps carries them, for reading only; the deck's own MDX is stamped", async () => {
    const files = new MemoryFiles();
    files.write("/deck/index.html", '<!doctype html><html><head></head><body><script type="module" src="./main.ts"></script></body></html>');
    files.write("/deck/main.ts", 'import S from "./slides/a.mdx";\nconsole.log(S);\n');
    files.write("/deck/slides/a.mdx", "# Hello *deck*\n");
    files.write("/deck/node_modules/react/package.json", '{"name":"react","main":"index.js"}');
    files.write("/deck/node_modules/react/index.js", "export const x = 1;\n");
    files.write("/deck/node_modules/react/jsx-runtime.js", "export const jsx = () => null, jsxs = () => null, Fragment = 0;\n");
    files.write("/deck/node_modules/@mdx-js/react/package.json", '{"name":"@mdx-js/react","main":"index.js"}');
    files.write("/deck/node_modules/@mdx-js/react/index.js", "export const useMDXComponents = () => ({});\n");
    const stamped = await buildDeck({ files, esbuild, html: "/deck/index.html", editStamps: true });
    expect(stamped.js).toContain("slides/a.mdx|2,8,1");
    // Without asking, the same deck builds without them.
    expect(hasStamps((await buildDeck({ files, esbuild, html: "/deck/index.html" })).js)).toBe(false);
  });

  test("an MDX file's stamped text nodes, as the compile reads them", async () => {
    const spans = await mdxTextSpans(SOURCE, "slides/a.mdx");
    expect(spans.filter((s) => s.exact).map((s) => SOURCE.slice(s.from!, s.to!))).toEqual(spans.filter((s) => s.exact).map((s) => s.value));
    expect(spans.map((s) => s.value)).toContain("Hello ");
    expect(spans.map((s) => s.value)).toContain("deck");
    const two = spans.find((s) => s.value === "Two & three")!;
    expect(two.exact).toBe(false);
    expect(SOURCE.slice(two.from!, two.to!)).toBe("Two &amp; three");
    // Code is not among them.
    expect(spans.map((s) => s.value).join("|")).not.toContain("const");
  });

  test("only whole stamp names count: an attribute that starts like one builds", async () => {
    expect(hasStamps('<img data-lst-image="" data-lst-title="x" data-lst-big>')).toBe(false);
    expect(hasStamps('{"data-lst-i": "slides/a.mdx#0-5"}')).toBe(true);
    expect(hasStamps("<li data-lst-i=x>")).toBe(true);
    expect(hasStamps("querySelector('[data-lst-b]')")).toBe(true);
    const files = new MemoryFiles();
    files.write("/deck/index.html", '<!doctype html><html><head></head><body><script type="module" src="./main.ts"></script></body></html>');
    files.write("/deck/main.ts", 'document.body.setAttribute("data-lst-image", "");\n');
    expect((await buildDeck({ files, esbuild, html: "/deck/index.html" })).html).toContain("data-lst-image");
  });
});
