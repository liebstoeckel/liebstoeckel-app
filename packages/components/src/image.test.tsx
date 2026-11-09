import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { Box } from "./box";
import { Image } from "./image";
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
});
