import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { Box } from "./box";
import { Image } from "./image";
import { Layer } from "./layer";
import { focusPercent, pictureFill, PlacedImage, zoomOf } from "./layouts/image-place";
import { mdxComponents } from "./mdx";

describe("Image", () => {
  test("one img that states its size, fills its frame and crops around the focus", () => {
    const html = renderToStaticMarkup(<Image src="data:image/webp;base64,AA" alt="Loaves on the counter" width={640} height={420} focus="50% 30%" />);
    expect(html.match(/<img/g)).toHaveLength(1);
    expect(html).toContain('width="640"');
    expect(html).toContain('height="420"');
    expect(html).toContain("width:640px;height:420px");
    expect(html).toContain("object-fit:cover");
    expect(html).toContain("object-position:50% 30%");
    expect(html).toContain('alt="Loaves on the counter"');
    // No edit stamp prefix of its own: a built deck must never look stamped.
    expect(html).not.toContain("data-lst");
  });

  test("contain shows the whole picture; rounded rounds it; an empty alt stays (a decorative picture)", () => {
    const html = renderToStaticMarkup(<Image src="x.webp" alt="" fit="contain" rounded />);
    expect(html).toContain("object-fit:contain");
    expect(html).toContain("object-position:50% 50%");
    expect(html).toContain("border-radius:16px");
    expect(html).toContain('alt=""');
    expect(html).not.toContain("width=");
  });

  test("only data attributes reach the element", () => {
    const html = renderToStaticMarkup(<Image src="x.webp" alt="a" data-lst-b="slides/a.mdx#0-9" {...({ onError: "alert(1)" } as object)} />);
    expect(html).toContain('data-lst-b="slides/a.mdx#0-9"');
    expect(html).not.toContain("alert");
  });

  test("in a sized Box the box's size wins and the image keeps its own fit", () => {
    const html = renderToStaticMarkup(
      <Box w={300} h={200}>
        <Image src="x.webp" alt="a" width={640} height={420} />
      </Box>,
    );
    expect(html).toContain("width:100%!important;height:100%!important;max-width:none!important;max-height:none!important");
    expect(html).toContain("object-fit:cover");
  });

  test("MDX slides get Image without an import, and markdown images stay inside their column", () => {
    expect(mdxComponents.Image).toBe(Image);
    expect(renderToStaticMarkup(mdxComponents.img({ src: "x.webp", alt: "a" }))).toContain('<img class="max-h-[480px] max-w-full" src="x.webp" alt="a"/>');
  });

  test("zoom enlarges the picture around its focus and clips it back to its frame", () => {
    // In the middle: scaled about the centre, an even margin cut off on every side.
    const mid = renderToStaticMarkup(<Image src="x.webp" alt="a" width={400} height={400} zoom={2} />);
    expect(mid).toContain("transform:scale(2)");
    expect(mid).toContain("transform-origin:50% 50%");
    expect(mid).toContain("clip-path:inset(25% 25% 25% 25%)");
    expect(mid).toContain('width="400"');
    // At a corner: the corner stays where it is, so only the far sides are cut off.
    const topLeft = pictureFill("cover", "0% 0%", 2);
    expect(topLeft).toMatchObject({ transform: "scale(2)", transformOrigin: "0% 0%", clipPath: "inset(0% 50% 50% 0%)" });
    const bottomRight = pictureFill("cover", "right bottom", 4);
    expect(bottomRight).toMatchObject({ transformOrigin: "100% 100%", objectPosition: "100% 100%", clipPath: "inset(75% 0% 0% 75%)" });
    // The right third of a wide picture: the focus at the right edge, half way down.
    expect(pictureFill("cover", "100% 50%", 1.5)).toMatchObject({ transformOrigin: "100% 50%", clipPath: "inset(16.667% 0% 16.667% 33.333%)" });
  });

  test("zoom clamps to 1..4, needs cover, and rounded corners stay round", () => {
    expect(zoomOf(9)).toBe(4);
    expect(zoomOf(0.5)).toBe(1);
    expect(zoomOf(1.234)).toBe(1.23);
    expect(zoomOf("2")).toBe(1);
    expect(zoomOf(Number.NaN)).toBe(1);
    expect(pictureFill("cover", "50% 50%", 12)).toMatchObject({ transform: "scale(4)" });
    expect(pictureFill("contain", "50% 50%", 2)).toEqual({ objectFit: "contain", objectPosition: "50% 50%" });
    expect(renderToStaticMarkup(<Image src="x.webp" alt="a" zoom={2} rounded />)).toContain("clip-path:inset(25% 25% 25% 25% round 8px)");
  });

  test("a picture without a zoom (or a zoom of 1) is drawn as before", () => {
    for (const html of [renderToStaticMarkup(<Image src="x.webp" alt="a" width={640} height={420} focus="50% 30%" />), renderToStaticMarkup(<Image src="x.webp" alt="a" width={640} height={420} focus="50% 30%" zoom={1} />)]) {
      expect(html).toContain("object-position:50% 30%");
      expect(html).not.toContain("transform");
      expect(html).not.toContain("clip-path");
    }
    expect(renderToStaticMarkup(<PlacedImage image={{ src: "x.webp", alt: "" }} />)).not.toContain("transform");
  });

  test("layout pictures and layer pictures take the same zoom", () => {
    const placed = renderToStaticMarkup(<PlacedImage image={{ src: "x.webp", alt: "", focus: "100% 0%", zoom: 2 }} radius={16} />);
    expect(placed).toContain("transform-origin:100% 0%");
    expect(placed).toContain("clip-path:inset(0% 0% 50% 50% round 8px)");
    const layer = renderToStaticMarkup(<Layer items={[{ id: "p1", kind: "image", src: "x.webp", alt: "", x: 0, y: 0, w: 200, h: 200, zoom: 3 }, { id: "p2", kind: "image", src: "y.webp", alt: "", x: 0, y: 0, w: 200, zoom: 7 as number }]} />);
    expect(layer).toContain("transform:scale(3)");
    expect(layer).toContain("transform:scale(4)");
    expect(renderToStaticMarkup(<Layer items={[{ id: "p1", kind: "image", src: "x.webp", alt: "", x: 0, y: 0, w: 200, zoom: 1 }]} />)).not.toContain("transform");
  });

  test("focus words read as percents", () => {
    expect(focusPercent("left top")).toEqual({ x: 0, y: 0 });
    expect(focusPercent("top right")).toEqual({ x: 100, y: 0 });
    expect(focusPercent("bottom")).toEqual({ x: 50, y: 100 });
    expect(focusPercent("30% 70%")).toEqual({ x: 30, y: 70 });
    expect(focusPercent("10px 4px")).toEqual({ x: 50, y: 50 });
  });
});
