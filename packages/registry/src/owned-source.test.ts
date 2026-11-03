import { test, expect } from "bun:test";
import { join } from "node:path";
import { REGISTRY_ROOT, type RegistryItem, type RegistryIndex } from "./index.ts";

// Every file an item lists is copied verbatim into the author's deck, where it
// becomes their source. It should read as theirs: no pointers into this
// project's internal decision records and no em dashes (the code style the
// scaffolded files follow).
test("files scaffolded into a deck carry no internal record pointers and no em dashes", async () => {
  const index = (await Bun.file(join(REGISTRY_ROOT, "registry.json")).json()) as RegistryIndex;
  const offenders: string[] = [];
  for (const entry of index.items) {
    const item = (await Bun.file(join(REGISTRY_ROOT, "items", `${entry.name}.json`)).json()) as RegistryItem;
    for (const f of item.files) {
      const text = await Bun.file(join(REGISTRY_ROOT, f.path)).text();
      text.split("\n").forEach((line, i) => {
        if (/\bADR[ -]?\d{2,4}\b/.test(line) || line.includes("\u2014")) offenders.push(`${f.path}:${i + 1}: ${line.trim()}`);
      });
    }
  }
  expect(offenders).toEqual([]);
});
