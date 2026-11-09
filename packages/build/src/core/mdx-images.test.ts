import { describe, expect, test } from "bun:test";
import { imageImportPath } from "./mdx-images.ts";
import { compileMdx } from "./mdx.ts";

describe("markdown images as imports", () => {
  test("relative paths to an image file are imported; everything else stays as written", () => {
    expect(imageImportPath("./assets/a.webp")).toBe("./assets/a.webp");
    expect(imageImportPath("../assets/Loaves%20today.JPG")).toBe("../assets/Loaves today.JPG");
    expect(imageImportPath("assets/a.png")).toBe("./assets/a.png");
    for (const url of ["https://x.test/a.png", "//x.test/a.png", "/a.png", "data:image/png;base64,AA", "./a.png?v=2", "./a.png#x", "../../secret.ts", "./data.json", "./a.mdx", "mailto:a@b.c"]) {
      expect(imageImportPath(url)).toBeNull();
    }
  });

  test("the compiled slide imports the file and shows it with its alt text and title", async () => {
    const js = await compileMdx('## Fresh\n\n![Loaves *today*](./assets/a.webp "On the counter") and ![Team](https://x.test/t.jpg)\n');
    expect(js).toContain('import __lst_image0 from "./assets/a.webp";');
    expect(js).toContain("src: __lst_image0");
    expect(js).toContain('alt: "Loaves today"');
    expect(js).toContain('title: "On the counter"');
    expect(js).toContain('src: "https://x.test/t.jpg"');
    expect(js).not.toContain("__lst_image1");
  });
});
