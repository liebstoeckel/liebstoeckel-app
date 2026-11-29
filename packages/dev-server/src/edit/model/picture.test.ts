import { describe, expect, test } from "bun:test";
import { applySplices } from "../splice";
import type { InsertContext, InsertPart } from "../insert";
import { blockPathAt, planInsertOp } from "./insert";
/** Insert as the editor plans it: the selected MDX block named by its place. */
function planInsert(ctx: InsertContext, part: InsertPart) {
  const file = ctx.files[ctx.slide];
  const src = file ? ctx.read(file) : null;
  const after = ctx.after && file && ctx.after.file === file && src !== null ? blockPathAt(src, ctx.after) : null;
  return planInsertOp(ctx, { op: "insert", list: "slide", after, value: part });
}

import { pictureAt, type PictureChange, type PictureTarget } from "../image";
import type { PlanContext } from "../plan";
import { planOp } from "./ops";
import { pictureSetOp, planPictureChange } from "./picture";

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

/** A change to a picture as the editor plans it: a layout's picture as a `set` op,
 *  a picture shown by an element through its own props. */
function planPicture(ctx: PlanContext, target: PictureTarget, change: PictureChange) {
  const file = ctx.slide.file!;
  const src = ctx.read(file)!;
  return target.kind === "part" ? planOp(file, src, pictureSetOp(change)) : planPictureChange(file, src, target, change);
}

function deck(extra: Record<string, string> = {}) {
  const files: Record<string, string> = { "main.tsx": MAIN, "slides/01-intro.tsx": FREE, "slides/02-title.tsx": TITLE, "slides/03-notes.mdx": MDX, ...extra };
  const ctx = (slide: number, after?: InsertContext["after"]): InsertContext => ({ entry: "main.tsx", read: (f) => files[f] ?? null, exists: (f) => f in files, files: FILES, slide, after });
  const plan = (slide: number): PlanContext => ({ read: (f) => files[f] ?? null, slide: { file: FILES[slide] ?? null, uses: [] } });
  const apply = (slide: number, part: InsertPart) => {
    const p = planInsert(ctx(slide), part);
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
  const change = (slide: number, target: PictureTarget, ch: PictureChange) => {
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

describe("changing a picture", () => {
  const sized: PictureTarget = { kind: "sized", width: 630, height: 420, nth: 0, of: 1 };
  const part: PictureTarget = { kind: "part", part: "image" };

  test("an Image: description, fill or fit, focus, each one splice, read back", () => {
    const d = deck();
    d.apply(2, photo);
    expect(pictureAt(d.plan(2), sized)).toEqual({ ok: true, state: { file: "slides/03-notes.mdx", form: "element", fits: true, path: "assets/counter.webp", alt: "", fit: "cover", focus: "50% 50%", zoom: 1 } });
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
    expect(!f.ok && f.words).toBe("Focus applies when the picture fills its frame.");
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
    expect(!a.ok && a.code).toBe("code");
    const f = planPicture(d.plan(2), t, { kind: "fit", fit: "contain" });
    expect(!f.ok && f.words).toContain("Image");
    const spread = deck({ "slides/02-title.tsx": TITLE.replace('subtitle="Since 1990"', "image={{ ...pic }}") });
    expect(planPicture(spread.plan(1), part, { kind: "alt", alt: "x" }).ok).toBe(false);
  });

  test("hostile values: other paths, a file out of the deck, a description too long", () => {
    const d = deck();
    d.apply(1, photo);
    const src = d.files["slides/02-title.tsx"]!;
    const set = (path: string, value: unknown) => planOp("slides/02-title.tsx", src, { op: "set", path, value });
    for (const [path, value] of [["image.src", "../../etc/x.png"], ["image.src", "/abs/x.png"], ["image.src", "assets/x.svg"], ["image.src", 5], ["image.fit", "stretch"], ["image.focus", { x: "1", y: 2 }], ["image.focus", { x: Infinity, y: 2 }], ["image.alt", "x".repeat(301)], ["image.alt", 5], ["image.onload", "x"], ["image", "x"]] as const) {
      expect(set(path, value).ok).toBe(false);
    }
  });
});
