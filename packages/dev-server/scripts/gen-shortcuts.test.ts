import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { dashboardOnly, END, GUIDE, shortcutTable, START, withTable } from "./gen-shortcuts.ts";

describe("the shortcut reference in the docs", () => {
  test("the cloud guide holds the table the editor's commands make (else: bun run gen:shortcuts)", () => {
    // A Windows checkout may turn the committed page's line ends into CRLF; the table is written with LF.
    const page = readFileSync(GUIDE, "utf8").replace(/\r\n/g, "\n");
    expect(page).toContain(START);
    expect(page).toContain(END);
    expect(withTable(page, shortcutTable())).toBe(page);
  });

  test("keys as each platform shows them, the rail's and the assistant's marked as the dashboard's", () => {
    const table = shortcutTable();
    expect(table).toContain("| Bold | <kbd>Ctrl+B</kbd> | <kbd>⌘B</kbd> |");
    expect(table).not.toContain("Mod+");
    expect(dashboardOnly("slide.delete")).toBe(true);
    expect(dashboardOnly("mode.point")).toBe(true);
    expect(dashboardOnly("bold")).toBe(false);
    expect(dashboardOnly("mode.leave")).toBe(false);
    expect(dashboardOnly("select.add")).toBe(false);
  });

  test("a page without the markers is refused, not appended to", () => {
    expect(() => withTable("# Cloud\n", "x")).toThrow(/markers/);
  });
});
