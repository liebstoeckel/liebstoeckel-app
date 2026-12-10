// The face a run names: past CSS keywords and faces the page could not draw, with its kind.

import { describe, expect, test } from "bun:test";
import { nocturne } from "@liebstoeckel/theme";
import { brandModel } from "../source/brand";
import { cssFamily, genericOf, resolveFamily, resolveFonts, stackEntries } from "./font";
import { fontXml, walkItems } from "./drawingml";
import { echoHtml } from "./echo";
import type { Capture, CapTextStyle, WalkText } from "./types";

const brand = brandModel(nocturne);
const PREFLIGHT_MONO = 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace';
const installed = (...names: string[]) => {
  const set = new Set(names.map((n) => n.toLowerCase()));
  return (n: string) => set.has(n.toLowerCase());
};

describe("the font stack", () => {
  test("entries keep their order; an unquoted keyword is a keyword, a quoted one a name", () => {
    expect(stackEntries('"JetBrains Mono Variable", ui-monospace, \'Fira Code\', "serif", monospace')).toEqual([
      { name: "JetBrains Mono Variable", keyword: false },
      { name: "ui-monospace", keyword: true },
      { name: "Fira Code", keyword: false },
      { name: "serif", keyword: false },
      { name: "monospace", keyword: true },
    ]);
  });

  test("the kind is the stack's first generic keyword's", () => {
    expect(genericOf(PREFLIGHT_MONO)).toBe("mono");
    expect(genericOf("system-ui, sans-serif")).toBe("sans");
    expect(genericOf('"Fraunces Variable", Georgia, serif')).toBe("serif");
    expect(genericOf("-apple-system, BlinkMacSystemFont, Roboto")).toBe("sans");
    expect(genericOf('"Inter"')).toBeUndefined();
    expect(genericOf("cursive")).toBeUndefined();
  });
});

describe("resolving the face", () => {
  test.each([
    ["ui-monospace", PREFLIGHT_MONO, installed("Liberation Mono"), { family: "Liberation Mono", generic: "mono" }],
    ["monospace", "monospace", installed("DejaVu Sans Mono"), { family: "Courier New", generic: "mono" }],
    ["system-ui", "system-ui, Roboto, sans-serif", installed("Roboto"), { family: "Roboto", generic: "sans" }],
    ["sans-serif", "sans-serif", installed(), { family: "Arial", generic: "sans" }],
    ["serif", 'serif, "Noto Serif"', installed("Noto Serif"), { family: "Noto Serif", generic: "serif" }],
    ["-apple-system", '-apple-system, BlinkMacSystemFont, "Segoe UI", Helvetica, Arial, sans-serif', installed("Arial"), { family: "Arial", generic: "sans" }],
  ] as const)("a stack starting with %s names a real face", (_k, stack, usable, want) => {
    expect(resolveFamily(stack, usable)).toEqual(want);
  });

  test("the brand's stacks keep the brand's faces, so the theme's fonts stay", () => {
    const loaded = installed(brand.fonts.heading, brand.fonts.body, brand.fonts.mono);
    for (const [stack, face] of [
      [`"${brand.fonts.heading}", serif`, "+mj-lt"],
      [`"${brand.fonts.body}", system-ui, sans-serif`, "+mn-lt"],
    ] as const) {
      const r = resolveFamily(stack, loaded);
      expect(fontXml("a:latin", r.family, r.generic, brand)).toBe(`<a:latin typeface="${face}"/>`);
    }
    const mono = resolveFamily(`"${brand.fonts.mono}", ui-monospace, monospace`, loaded);
    expect(mono).toEqual({ family: brand.fonts.mono, generic: "mono" });
    expect(fontXml("a:latin", mono.family, mono.generic, brand)).toBe(`<a:latin typeface="${brand.fonts.mono}" pitchFamily="49"/>`);
  });

  test("a first name the page cannot draw gives way to the next it can", () => {
    expect(resolveFamily('SFMono-Regular, Menlo, "Liberation Mono", monospace', installed("Liberation Mono"))).toEqual({ family: "Liberation Mono", generic: "mono" });
    expect(resolveFamily('"Not Installed", Georgia, serif', installed())).toEqual({ family: "Times New Roman", generic: "serif" });
    expect(resolveFamily('"Not Installed"', installed())).toEqual({ family: "Arial" });
  });

  test("without word of what the page can draw, the first named entry", () => {
    expect(resolveFamily(PREFLIGHT_MONO)).toEqual({ family: "SFMono-Regular", generic: "mono" });
  });

  test("a capture's texts are resolved against its faces; one without a stack keeps its family", () => {
    const style = (over: Partial<CapTextStyle>): CapTextStyle => ({ family: "ui-monospace", size: 16, weight: 400, italic: false, color: "rgb(0, 0, 0)", transform: "none", letterSpacing: 0, lineHeight: 0, decoration: "none", align: "start", whiteSpace: "pre", opacity: 1, variation: "normal", ...over });
    const cap: Capture = {
      els: [],
      inline: [
        { kind: "text", el: 0, segs: [], style: style({ stack: PREFLIGHT_MONO }) },
        { kind: "br", el: 0 },
        { kind: "text", el: 0, segs: [], style: style({}) },
      ],
      faces: ["Liberation Mono"],
    };
    const out = resolveFonts(cap).inline;
    expect(out[0]).toMatchObject({ style: { family: "Liberation Mono", generic: "mono" } });
    expect(out[2]).toMatchObject({ style: { family: "ui-monospace" } });
    expect((out[2] as { style: CapTextStyle }).style.generic).toBeUndefined();
  });
});

describe("the face in the file and the echo", () => {
  test("each kind's pitchFamily; none without a kind", () => {
    expect(fontXml("a:latin", "Courier New", "mono", brand)).toBe('<a:latin typeface="Courier New" pitchFamily="49"/>');
    expect(fontXml("a:latin", "Arial", "sans", brand)).toBe('<a:latin typeface="Arial" pitchFamily="34"/>');
    expect(fontXml("a:buFont", "Times New Roman", "serif", brand)).toBe('<a:buFont typeface="Times New Roman" pitchFamily="18"/>');
    expect(fontXml("a:latin", "Comic Sans", undefined, brand)).toBe('<a:latin typeface="Comic Sans"/>');
  });

  test("a code line is one run per line, one break between lines, the face real and its kind stated", () => {
    const run = { text: "const a = 1\nconst b = 2", family: "Liberation Mono", generic: "mono" as const, size: 16, bold: false, italic: false, caps: false, color: "#FFFFFF", alpha: 1, spacing: 0, underline: false, strike: false };
    const t: WalkText = { kind: "text", el: 1, frame: { x: 10, y: 10, w: 200, h: 40 }, paragraphs: [{ runs: [run] }], align: "l", lineHeight: 20, size: 16, family: "Liberation Mono", generic: "mono" };
    const xml = walkItems([t], "slide4", brand)[0]!.part.xml;
    expect(xml.match(/<a:br>/g)).toHaveLength(1);
    expect(xml).toContain('<a:latin typeface="Liberation Mono" pitchFamily="49"/>');
    expect(xml).not.toContain("ui-monospace");
    const html = echoHtml([t]);
    expect(html).toContain("font-family:&quot;Liberation Mono&quot;, monospace");
    expect(html).not.toContain("'ui-monospace'");
  });

  test("the CSS family quotes the name and adds the generic", () => {
    expect(cssFamily("Fira Code", "mono")).toBe('"Fira Code", monospace');
    expect(cssFamily("Inter")).toBe('"Inter"');
  });
});
