// The keyboard shortcut reference in the docs, generated from the command registry
// the editor's own shortcut sheet reads: one table per group of the sheet, the keys
// as Windows and Linux and as a Mac show them. `bun run gen:shortcuts` writes it
// between the markers in the cloud guide; gen-shortcuts.test.ts regenerates it and
// fails when the page and the registry differ.

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { command, keyLabel, shortcutSheet, shownKeys, type CommandId, type EditState } from "../src/edit/index.ts";

export const GUIDE = join(import.meta.dir, "../../docs/src/content/docs/guides/cloud.mdx");
export const START = "{/* shortcuts:start, generated from the editor's commands by `bun run gen:shortcuts`; edit those, not this table */}";
export const END = "{/* shortcuts:end */}";

// What the dev shell offers (no slide rail, no assistant, no gallery of layouts), and
// what the dashboard does: a command whose keys work only in the second is marked.
const NEUTRAL: EditState = { on: true, text: null, part: null, block: null, sized: null, picture: null, movable: false, canUndo: true, canRedo: true, rail: null, host: {} };
const DEV_HOST: EditState["host"] = { nav: true, shortcuts: true, selectAll: true, layer: { ok: true } };
const DASHBOARD_HOST: EditState["host"] = { ...DEV_HOST, assistant: true, slides: true, point: true, newSlide: { off: null }, changeLayout: { off: null }, layer: { ok: true, pictures: true } };

/** Whether a command's keys work only in the dashboard (not in `liebstoeckel dev`). */
export function dashboardOnly(id: string): boolean {
  // Keys of no command of their own (Shift+click, a drag, the keys while typing).
  const c = command(id as CommandId) as ReturnType<typeof command> | undefined;
  if (!c) return false;
  if (c.rail || c.editorOnly) return true;
  const hidden = (host: EditState["host"]) => c.when({ ...NEUTRAL, host }) === "hidden";
  return hidden(DEV_HOST) && !hidden(DASHBOARD_HOST);
}

/** Text safe in an MDX table cell. */
const cell = (s: string) => s.replace(/[{}<>|\\]/g, (c) => `\\${c}`);
const keys = (names: readonly string[], mac: boolean) =>
  shownKeys(names, mac)
    .map((k) => `<kbd>${cell(keyLabel(k, mac))}</kbd>`)
    .join(" or ");
const sentence = (s: string) => `${s.charAt(0).toUpperCase()}${s.slice(1)}`;

/** The reference as Markdown: a heading and a table per group, in the sheet's order. */
export function shortcutTable(): string {
  const out: string[] = [];
  for (const g of shortcutSheet()) {
    out.push(`#### ${g.group}`, "", "| Action | Windows and Linux | Mac | When |", "| --- | --- | --- | --- |");
    for (const e of g.entries) {
      const when = [e.when ? sentence(e.when) : "", dashboardOnly(e.id) ? "Dashboard only." : ""].filter(Boolean).join(". ").replace(/\.\./g, ".");
      out.push(`| ${cell(e.title)} | ${keys(e.keys, false)} | ${keys(e.keys, true)} | ${cell(when)} |`);
    }
    out.push("");
  }
  return out.join("\n").trimEnd();
}

/** The guide with the table between its markers replaced by `table`. */
export function withTable(page: string, table: string): string {
  const a = page.indexOf(START);
  const b = page.indexOf(END);
  if (a < 0 || b < a) throw new Error(`the cloud guide has no ${START} ... ${END} markers`);
  return `${page.slice(0, a + START.length)}\n\n${table}\n\n${page.slice(b)}`;
}

if (import.meta.main) {
  const page = readFileSync(GUIDE, "utf8");
  const next = withTable(page, shortcutTable());
  if (next === page) console.log("The shortcut reference is up to date.");
  else {
    writeFileSync(GUIDE, next);
    console.log("Wrote the shortcut reference into the cloud guide.");
  }
}
