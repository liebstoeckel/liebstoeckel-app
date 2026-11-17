import { describe, expect, test } from "bun:test";
import { applySplices } from "./splice";
import { mdxBlocks } from "./blocks";
import { planInsert, insertWhere, type InsertContext, type InsertPart } from "./insert";
import { attrString, fittedSize, focusPoint, focusText, imagePath, imageSlug, importName, otherImporters, pictureAt, type PictureTarget } from "./image";
import { planPicture } from "./parity";
import { deckTextFiles, slideFilesAt } from "./slides";
import type { PlanContext } from "./plan";

const MAIN = `import { Present } from "@liebstoeckel/engine";
import Slide01 from "./slides/01-intro";
import Slide02 from "./slides/02-title";
import Slide03 from "./slides/03-notes";

export default function Deck() {
  return <Present title="Deck" slides={[Slide01, Slide02, Slide03]} />;
}
`;
const FREE = `export default function Slide01() {\n  return (\n    <div className="flex flex-col gap-6">\n      <h1>Hello</h1>\n    </div>\n  );\n}\n`;
const TITLE = `import { TitleSlide } from "@liebstoeckel/components";\n\nexport default function Slide02() {\n  return <TitleSlide title="Bakery" subtitle="Since 1990" />;\n}\n`;
const MDX = `# Ranking\n\nA paragraph.\n\nThe end.\n`;
const FILES = ["slides/01-intro.tsx", "slides/02-title.tsx", "slides/03-notes.mdx"];

function deck(extra: Record<string, string> = {}) {
  const files: Record<string, string> = { "main.tsx": MAIN, "slides/01-intro.tsx": FREE, "slides/02-title.tsx": TITLE, "slides/03-notes.mdx": MDX, ...extra };
  const ctx = (slide: number, after?: InsertContext["after"]): InsertContext => ({ entry: "main.tsx", read: (f) => files[f] ?? null, exists: (f) => f in files, files: FILES, slide, after });
  const plan = (slide: number): PlanContext => ({ read: (f) => files[f] ?? null, slide: { file: FILES[slide] ?? null, uses: [] } });
  const apply = (slide: number, part: InsertPart, after?: InsertContext["after"]) => {
    const p = planInsert(ctx(slide, after), part);
    if (!p.ok) return p;
    for (const c of p.changes) {
      if ("create" in c) files[c.file] = c.create;
      else {
        const r = applySplices(files[c.file]!, c.splices);
        if (!r.ok) throw new Error(`splices on ${c.file} did not apply`);
        files[c.file] = r.text;
      }
    }
    return p;
  };
  const change = (slide: number, target: PictureTarget, ch: Parameters<typeof planPicture>[2]) => {
    const p = planPicture(plan(slide), target, ch);
    if (!p.ok) return p;
    const file = FILES[slide]!;
    const r = applySplices(files[file]!, p.splices);
    if (!r.ok) throw new Error("did not apply");
    files[file] = r.text;
    return p;
  };
  return { files, ctx, plan, apply, change };
}

const photo: InsertPart = { kind: "image", path: "assets/counter.webp", width: 2560, height: 1707 };

describe("naming a picture", () => {
  test("slugs and import names stay plain and never a reserved word", () => {
    expect(imageSlug("Zähler Foto (1).JPG")).toBe("zahler-foto-1");
    expect(imageSlug("../../etc/passwd")).toBe("etc-passwd");
    expect(imageSlug('"><script>.png')).toBe("script");
    expect(imageSlug("....png")).toBe("image");
    expect(importName("counter-photo")).toBe("counterPhoto");
    expect(importName("2024-team")).toBe("image2024Team");
    expect(importName("default")).toBe("defaultImage");
    expect(importName("import")).toBe("importImage");
  });

  test("a path is reused for the same picture, numbered for another", () => {
    const m = { "assets/counter.webp": { hash: "a".repeat(22) } };
    expect(imagePath(m, [], "counter", ".webp", "a".repeat(22))).toEqual({ path: "assets/counter.webp", reused: true });
    expect(imagePath(m, [], "counter", ".webp", "b".repeat(22))).toEqual({ path: "assets/counter-2.webp", reused: false });
    expect(imagePath({}, ["assets/counter.png"], "counter", ".png", "c".repeat(22)).path).toBe("assets/counter-2.png");
  });

  test("a picture's frame keeps its shape inside 640x420", () => {
    expect(fittedSize(2560, 1707)).toEqual({ width: 630, height: 420 });
    expect(fittedSize(1000, 2000)).toEqual({ width: 210, height: 420 });
    expect(fittedSize(300, 200)).toEqual({ width: 300, height: 200 });
  });

  test("descriptions with quotes, braces or tags become JavaScript strings", () => {
    expect(attrString("Loaves on the counter")).toBe('"Loaves on the counter"');
    expect(attrString('Say "cheese"')).toBe('{"Say \\"cheese\\""}');
    expect(attrString("a {b} </script>")).toBe('{"a {b} </script>"}');
    expect(attrString("back\\slash")).toBe('{"back\\\\slash"}');
  });
});

describe("inserting a picture", () => {
  test("MDX: the import at the top and Image after the selected block, Image itself not imported", () => {
    const d = deck();
    const para = mdxBlocks(MDX).find((b) => MDX.slice(b.from, b.to) === "A paragraph.")!;
    const p = d.apply(2, photo, { file: "slides/03-notes.mdx", from: para.from, to: para.to });
    expect(p.ok && p.focus).toBe(2);
    expect(d.files["slides/03-notes.mdx"]).toBe('import counter from "../assets/counter.webp";\n\n# Ranking\n\nA paragraph.\n\n<Image src={counter} alt="" width={630} height={420} />\n\nThe end.\n');
  });

  test("MDX: a second insert of the same picture reuses its import", () => {
    const d = deck();
    d.apply(2, photo);
    d.apply(2, photo);
    const out = d.files["slides/03-notes.mdx"]!;
    expect(out.match(/^import counter/gm)!.length).toBe(1);
    expect(out.match(/<Image src=\{counter\}/g)!.length).toBe(2);
  });

  test("a word in MDX prose is not a name: the import keeps its plain name", () => {
    const d = deck({ "slides/03-notes.mdx": "# At the counter\n\nThe counter in the morning. {counted}\n" });
    d.apply(2, photo);
    expect(d.files["slides/03-notes.mdx"]).toStartWith('import counter from "../assets/counter.webp";');
    const used = deck({ "slides/03-notes.mdx": "# Count\n\nWe sold {counter} loaves.\n" });
    used.apply(2, photo);
    expect(used.files["slides/03-notes.mdx"]).toStartWith('import counter2 from "../assets/counter.webp";');
  });

  test("a name the slide uses for something else gets a number", () => {
    const d = deck({ "slides/03-notes.mdx": `export const counter = 3;\n\n# Ranking\n` });
    d.apply(2, photo);
    expect(d.files["slides/03-notes.mdx"]).toContain('import counter2 from "../assets/counter.webp";');
    expect(d.files["slides/03-notes.mdx"]).toContain("<Image src={counter2}");
  });

  test("TSX with a plain root: Image imported from the components, the element before the closing tag", () => {
    const d = deck();
    const p = d.apply(0, photo);
    expect(p.ok && p.needs.packages).toEqual(["@liebstoeckel/components"]);
    const out = d.files["slides/01-intro.tsx"]!;
    expect(out).toContain('import counter from "../assets/counter.webp";');
    expect(out).toContain('import { Image } from "@liebstoeckel/components";');
    expect(out).toContain('      <h1>Hello</h1>\n      <Image src={counter} alt="" width={630} height={420} />\n    </div>');
  });

  test("a layout slide with an empty image place takes it there", () => {
    const d = deck();
    expect(insertWhere(d.ctx(1), "image")).toEqual({ where: "place" });
    expect(insertWhere(d.ctx(1), "text")).toEqual({ where: "new-slide" });
    const p = d.apply(1, photo);
    expect(p.ok && p.focus).toBe(1);
    expect(d.files["slides/02-title.tsx"]).toBe(
      `import { TitleSlide } from "@liebstoeckel/components";\nimport counter from "../assets/counter.webp";\n\nexport default function Slide02() {\n  return <TitleSlide title="Bakery" subtitle="Since 1990" image={{ src: counter, alt: "" }} />;\n}\n`,
    );
  });

  test("a layout whose place is taken: a new ImageSlide after it", () => {
    const d = deck();
    d.apply(1, photo);
    expect(insertWhere(d.ctx(1), "image")).toEqual({ where: "new-slide" });
    const p = d.apply(1, { ...photo, path: "assets/team.webp" });
    expect(p.ok && p.focus).toBe(2);
    const created = d.files["slides/02a-image.tsx"]!;
    expect(created).toBe(`import { ImageSlide } from "@liebstoeckel/components";\nimport team from "../assets/team.webp";\n\nexport default function NewImage() {\n  return <ImageSlide image={{ src: team, alt: "" }} />;\n}\n`);
    expect(d.files["main.tsx"]).toContain("slides={[Slide01, Slide02, newImage, Slide03]}");
  });

  test("a path that is not a deck picture is refused", () => {
    const d = deck();
    for (const path of ["../x.webp", "/etc/a.png", "assets/a.svg", "assets/a.webp.tsx", "https://x/a.png"]) {
      expect(planInsert(d.ctx(2), { ...photo, path } as InsertPart).ok).toBe(false);
    }
    expect(planInsert(d.ctx(2), { ...photo, width: 0 } as InsertPart).ok).toBe(false);
  });

  test("the slide map still reads a slide that imports a picture", () => {
    const d = deck();
    d.apply(2, photo);
    d.apply(0, photo);
    d.files["index.html"] = '<div id="root"></div><script type="module" src="./main.tsx"></script>';
    const files = deckTextFiles((f) => d.files[f] ?? null, () => Object.keys(d.files));
    expect(slideFilesAt(files, 2)?.file).toBe("slides/03-notes.mdx");
    expect(slideFilesAt(files, 0)?.file).toBe("slides/01-intro.tsx");
  });
});

describe("changing a picture", () => {
  const sized: PictureTarget = { kind: "sized", width: 630, height: 420, nth: 0, of: 1 };
  const part: PictureTarget = { kind: "part", part: "image" };

  test("an Image: description, fill or fit, focus, each one splice, read back", () => {
    const d = deck();
    d.apply(2, photo);
    expect(pictureAt(d.plan(2), sized)).toEqual({ ok: true, state: { file: "slides/03-notes.mdx", form: "element", fits: true, path: "assets/counter.webp", alt: "", fit: "cover", focus: "50% 50%" } });
    expect(d.change(2, sized, { kind: "alt", alt: '  Loaves on   the "counter" ' }).ok).toBe(true);
    expect(d.files["slides/03-notes.mdx"]).toContain('alt={"Loaves on the \\"counter\\""}');
    d.change(2, sized, { kind: "focus", x: 30.4, y: 71.6 });
    d.change(2, sized, { kind: "alt", alt: "Loaves" });
    expect(d.files["slides/03-notes.mdx"]).toContain('<Image src={counter} alt="Loaves" width={630} height={420} focus="30% 72%" />');
    d.change(2, sized, { kind: "fit", fit: "contain" });
    const st = pictureAt(d.plan(2), sized);
    expect(st.ok && st.state).toMatchObject({ alt: "Loaves", fit: "contain", focus: "30% 72%" });
    // Focus means nothing while the whole picture shows.
    const f = planPicture(d.plan(2), sized, { kind: "focus", x: 10, y: 10 });
    expect(!f.ok && f.refusal.words).toBe("Focus applies when the picture fills its frame.");
    // Nothing to change: no splices.
    const same = planPicture(d.plan(2), sized, { kind: "fit", fit: "contain" });
    expect(same.ok && same.splices).toEqual([]);
  });

  test("a layout's image place: entries added and rewritten in the object", () => {
    const d = deck();
    d.apply(1, photo);
    expect(d.change(1, part, { kind: "alt", alt: "The shop" }).ok).toBe(true);
    d.change(1, part, { kind: "fit", fit: "contain" });
    d.change(1, part, { kind: "fit", fit: "cover" });
    d.change(1, part, { kind: "focus", x: 50, y: 20 });
    expect(d.files["slides/02-title.tsx"]).toContain('image={{ src: counter, alt: "The shop", fit: "cover", focus: "50% 20%" }}');
    const st = pictureAt(d.plan(1), part);
    expect(st.ok && st.state).toMatchObject({ form: "layout", path: "assets/counter.webp", alt: "The shop", focus: "50% 20%" });
  });

  test("a multi-line image object with a trailing comma keeps its shape", () => {
    const d = deck({ "slides/02-title.tsx": `import { TitleSlide } from "@liebstoeckel/components";\nimport shop from "../assets/shop.png";\n\nexport default function Slide02() {\n  return (\n    <TitleSlide\n      title="Bakery"\n      image={{\n        src: shop,\n        alt: "",\n      }}\n    />\n  );\n}\n` });
    d.change(1, part, { kind: "focus", x: 0, y: 100 });
    expect(d.files["slides/02-title.tsx"]).toContain('        alt: "",\n        focus: "0% 100%",\n      }}');
  });

  test("a replacement of another type: the import's path changes, nothing else", () => {
    const d = deck();
    d.apply(2, photo);
    const before = d.files["slides/03-notes.mdx"]!;
    expect(d.change(2, sized, { kind: "path", to: "assets/counter.png" }).ok).toBe(true);
    expect(d.files["slides/03-notes.mdx"]).toBe(before.replace('"../assets/counter.webp"', '"../assets/counter.png"'));
    expect(planPicture(d.plan(2), sized, { kind: "path", to: "../../x.png" }).ok).toBe(false);
  });

  test("code is refused, a plain img takes only its description", () => {
    const d = deck({ "slides/03-notes.mdx": `import shop from "../assets/shop.png";\n\n<img src={shop} alt={label} width={400} height={300} />\n` });
    const t: PictureTarget = { kind: "sized", width: 400, height: 300, nth: 0, of: 1 };
    const a = planPicture(d.plan(2), t, { kind: "alt", alt: "x" });
    expect(!a.ok && a.refusal.code).toBe("from-code");
    const f = planPicture(d.plan(2), t, { kind: "fit", fit: "contain" });
    expect(!f.ok && f.refusal.words).toContain("Image");
    const spread = deck({ "slides/02-title.tsx": TITLE.replace('subtitle="Since 1990"', "image={{ ...pic }}") });
    expect(planPicture(spread.plan(1), part, { kind: "alt", alt: "x" }).ok).toBe(false);
  });

  test("who else imports a picture", () => {
    const d = deck();
    d.apply(2, photo);
    d.apply(0, photo);
    const read = (f: string) => d.files[f] ?? null;
    expect(otherImporters(read, Object.keys(d.files), "assets/counter.webp", "slides/03-notes.mdx")).toBe(true);
    expect(otherImporters(read, Object.keys(d.files), "assets/other.webp", "slides/03-notes.mdx")).toBe(false);
  });

  test("focus values read back as a point", () => {
    expect(focusText(-5, 140)).toBe("0% 100%");
    expect(focusPoint("30% 72%")).toEqual({ x: 30, y: 72 });
    expect(focusPoint("left top")).toEqual({ x: 0, y: 0 });
    expect(focusPoint("top right")).toEqual({ x: 100, y: 0 });
    expect(focusPoint("nonsense")).toEqual({ x: 50, y: 50 });
  });
});

describe("pictures from the page", () => {
  test("a pasted picture and a file drag are read strictly", async () => {
    const { readFrameEdit, MAX_PASTE_BYTES } = await import("./messages");
    const src = "lst-page";
    expect(readFrameEdit({ source: src, type: "edit-file-drag", on: true }, src)).toEqual({ type: "edit-file-drag", on: true });
    const data = new Uint8Array([0xff, 0xd8, 0xff]).buffer;
    expect(readFrameEdit({ source: src, type: "edit-paste-file", name: "a/../b\u0000.png", mime: "image/png", data }, src)).toEqual({ type: "edit-paste-file", name: "a..b.png", mime: "image/png", data });
    expect(readFrameEdit({ source: src, type: "edit-paste-file", name: "x", mime: "text/html", data }, src)).toMatchObject({ mime: "" });
    expect(readFrameEdit({ source: src, type: "edit-paste-file", name: "x", data: "not bytes" }, src)).toBeNull();
    expect(readFrameEdit({ source: src, type: "edit-paste-file", name: "x", data: new ArrayBuffer(0) }, src)).toBeNull();
    expect(MAX_PASTE_BYTES).toBe(25 * 1024 * 1024);
  });
});
