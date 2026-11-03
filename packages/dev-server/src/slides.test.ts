import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findEntryFile, resolveSlideFiles } from "./slides";

const ENTRY = `
import { StrictMode } from "react";
import { Present } from "@liebstoeckel/engine";
import Title from "./slides/01-title.mdx";
import Agenda from "./slides/02-agenda.mdx";
import Closing, { notes } from "./slides/03-closing";
import { Travel as Trip } from "./slides/06-travel";

createRoot(document.getElementById("root")!).render(
  <Present slides={[Title, Agenda, Closing, Trip]} />,
);
`;

describe("resolveSlideFiles against a real deck layout", () => {
  test("maps identifiers to existing files, extensionless imports resolved", () => {
    const dir = mkdtempSync(join(tmpdir(), "lst-dev-slides-"));
    mkdirSync(join(dir, "slides"), { recursive: true });
    writeFileSync(join(dir, "index.html"), '<html><body><script type="module" src="./main.tsx"></script></body></html>');
    writeFileSync(join(dir, "main.tsx"), ENTRY);
    writeFileSync(join(dir, "slides", "01-title.mdx"), "# t");
    writeFileSync(join(dir, "slides", "02-agenda.mdx"), "# a");
    writeFileSync(join(dir, "slides", "03-closing.tsx"), "export default () => null");
    // 06-travel deliberately missing on disk
    expect(resolveSlideFiles(dir)).toEqual([
      "slides/01-title.mdx",
      "slides/02-agenda.mdx",
      "slides/03-closing.tsx",
      null,
    ]);
  });

  test("no entry script or no slides array yields null", () => {
    const dir = mkdtempSync(join(tmpdir(), "lst-dev-slides2-"));
    writeFileSync(join(dir, "index.html"), "<html><body></body></html>");
    expect(findEntryFile(dir)).toBeNull();
    expect(resolveSlideFiles(dir)).toBeNull();
  });
});
