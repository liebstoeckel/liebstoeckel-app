import { describe, expect, test } from "bun:test";
import { outsideUrls } from "./outside-urls.ts";

describe("outside URLs", () => {
  test("img and Image sources, markdown images and CSS url(), with their lines", () => {
    const mdx = `# Hi\n\n![Team](https://example.com/team.jpg)\n\n<img src="https://cdn.example.com/a.png" alt="" />\n\n![Local](./assets/a.webp)\n`;
    expect(outsideUrls("slides/a.mdx", mdx)).toEqual([
      { url: "https://example.com/team.jpg", line: 3, column: 9 },
      { url: "https://cdn.example.com/a.png", line: 5, column: 11 },
    ]);
    const tsx = `export default () => <div style={{ backgroundImage: "url(https://x.test/bg.jpg)" }}><Image src={"//x.test/b.png"} alt="b" /></div>;`;
    expect(outsideUrls("slides/b.tsx", tsx).map((u) => u.url)).toEqual(["https://x.test/bg.jpg", "//x.test/b.png"]);
    expect(outsideUrls("brands/x.css", `a{background:url("https://x.test/c.png")}\n@import url("https://fonts.example/css");`).map((u) => u.url)).toEqual(["https://x.test/c.png"]);
  });

  test("imports, data URLs and relative paths are fine; markdown image syntax counts only in Markdown", () => {
    expect(outsideUrls("slides/a.tsx", `import logo from "./logo.svg";\n<img src={logo} />\n<img src="data:image/png;base64,AA" />\n<img src="./a.png" />`)).toEqual([]);
    expect(outsideUrls("slides/a.tsx", `const s = "![x](https://x.test/a.png)";`)).toEqual([]);
    expect(outsideUrls("slides/a.mdx", `[a link](https://liebstoeckel.app) is not an image`)).toEqual([]);
  });
});
