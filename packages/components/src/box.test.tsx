import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { Box } from "./box";

describe("Box", () => {
  test("x and y shift it from its place, w and h size it; only data attributes reach the element", () => {
    const html = renderToStaticMarkup(
      // A prop that is not data-* is dropped (an editor's stamps pass, nothing else).
      <Box x={40} y={-12} w={300} data-lst-b="slides/a.mdx#0-9" {...({ onClick: "alert(1)" } as object)}>
        <p>Hi</p>
      </Box>,
    );
    expect(html).toContain('data-lst-b="slides/a.mdx#0-9"');
    expect(html).toContain("translate:40px -12px");
    expect(html).toContain("width:300px");
    expect(html).not.toContain("onClick");
    expect(html).not.toContain("alert");
  });

  test("at home and unsized it is a plain wrapper", () => {
    const html = renderToStaticMarkup(<Box>Hi</Box>);
    expect(html).toBe('<div data-box="">Hi</div>');
  });
});
