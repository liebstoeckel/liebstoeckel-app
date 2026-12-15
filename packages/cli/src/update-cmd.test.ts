import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import {
  bunGlobalDir,
  cliInstallRoot,
  duplicateScopeVersions,
  exactPins,
  isExactPin,
  planUpdate,
  reportAutoPatches,
  restoreExactPins,
  upgradeNotes,
  versionChanges,
} from "./update-cmd";

// Paths of this system (its separator), as the CLI sees them at run time.
const GLOBAL = join("/home/u/.bun/install/global");
const inGlobal = join(GLOBAL, "node_modules", "@liebstoeckel", "cli", "src", "update-cmd.ts");
const inDeck = join("/work/deck/node_modules/@liebstoeckel/cli/src/update-cmd.ts");
const none = { hostRoot: null, hostDeps: [], unmanagedCli: null };

describe("planUpdate (pure)", () => {
  test("deck-local: exactly the declared @liebstoeckel/* deps, sorted, scope-filtered", () => {
    const plan = planUpdate({
      deckPkg: {
        dependencies: { "@liebstoeckel/engine": "^0.3.0", react: "^19.0.0", "@liebstoeckel/cli": "^0.3.0" },
        devDependencies: { "@liebstoeckel/thumbnails": "^0.2.0", typescript: "^5.0.0" },
      },
      cliSrcPath: inDeck,
      globalDir: GLOBAL,
    });
    expect(plan).toEqual({
      deckDeps: ["@liebstoeckel/cli", "@liebstoeckel/engine", "@liebstoeckel/thumbnails"],
      global: false,
      ...none,
    });
  });

  test("global-only: no deck deps, CLI under Bun's global dir", () => {
    const plan = planUpdate({ deckPkg: null, cliSrcPath: inGlobal, globalDir: GLOBAL });
    expect(plan).toEqual({ deckDeps: [], global: true, ...none });
  });

  test("both shapes at once", () => {
    const plan = planUpdate({
      deckPkg: { dependencies: { "@liebstoeckel/engine": "^0.3.0" } },
      cliSrcPath: inGlobal,
      globalDir: GLOBAL,
    });
    expect(plan).toEqual({ deckDeps: ["@liebstoeckel/engine"], global: true, ...none });
  });

  test("scaffold shape: the CLI's own install root updates too, ending the nag loop", () => {
    const plan = planUpdate({
      deckPkg: { dependencies: { "@liebstoeckel/engine": "^0.3.0" } }, // deck does NOT declare cli
      cliSrcPath: "/work/proj/node_modules/@liebstoeckel/cli/src/update-cmd.ts",
      globalDir: GLOBAL,
      deckRoot: "/work/proj/my-deck",
      hostRoot: "/work/proj",
      hostPkg: { dependencies: { "@liebstoeckel/cli": "^0.3.0" } },
    });
    expect(plan).toEqual({
      deckDeps: ["@liebstoeckel/engine"],
      global: false,
      hostRoot: "/work/proj",
      hostDeps: ["@liebstoeckel/cli"],
      unmanagedCli: null,
    });
  });

  test("hostRoot equal to the deck collapses into the deck shape", () => {
    const plan = planUpdate({
      deckPkg: { dependencies: { "@liebstoeckel/cli": "^0.3.0" } },
      cliSrcPath: inDeck,
      globalDir: GLOBAL,
      deckRoot: "/work/deck",
      hostRoot: "/work/deck",
      hostPkg: { dependencies: { "@liebstoeckel/cli": "^0.3.0" } },
    });
    expect(plan).toEqual({ deckDeps: ["@liebstoeckel/cli"], global: false, ...none });
  });

  test("a CLI install this command cannot update yields the honest warning, not silence", () => {
    const plan = planUpdate({
      deckPkg: { dependencies: { "@liebstoeckel/engine": "^0.3.0" } },
      cliSrcPath: "/work/proj/node_modules/@liebstoeckel/cli/src/update-cmd.ts",
      globalDir: GLOBAL,
      deckRoot: "/work/proj/my-deck",
      hostRoot: "/work/proj",
      hostPkg: { dependencies: { react: "^19.0.0" } }, // root does not declare the cli
    });
    expect(plan).toMatchObject({ deckDeps: ["@liebstoeckel/engine"], hostDeps: [] });
    expect((plan as { unmanagedCli: string | null }).unmanagedCli).toContain("not managed");
  });

  test("nothing anywhere to act on is a clear error", () => {
    const plan = planUpdate({
      deckPkg: { dependencies: { react: "^19.0.0" } },
      cliSrcPath: "/work/somewhere/cli.ts",
      globalDir: GLOBAL,
    });
    expect(plan).toHaveProperty("error");
  });

  test("a lookalike prefix outside the global dir does not count as global", () => {
    const plan = planUpdate({
      deckPkg: null,
      cliSrcPath: GLOBAL + "-backup/cli/src/update-cmd.ts",
      globalDir: GLOBAL,
    });
    expect(plan).toHaveProperty("error");
  });
});

describe("cliInstallRoot (pure)", () => {
  test("a node_modules install maps to its project root", () => {
    expect(cliInstallRoot(join("/work/proj/node_modules/@liebstoeckel/cli/src/update-cmd.ts"))).toBe(join("/work/proj"));
  });
  test("nested installs map to the innermost owning root", () => {
    expect(cliInstallRoot(join("/a/node_modules/x/node_modules/@liebstoeckel/cli/src/cli.ts"))).toBe(join("/a/node_modules/x"));
  });
  test("a repo checkout (no node_modules segment) is null", () => {
    expect(cliInstallRoot(join("/home/dev/present-it/packages/cli/src/update-cmd.ts"))).toBeNull();
  });
});

describe("duplicateScopeVersions (pure)", () => {
  test("flags a name resolved to two versions, ignores clean names", () => {
    const dups = duplicateScopeVersions([
      { name: "@liebstoeckel/engine", version: "0.3.10" },
      { name: "@liebstoeckel/engine", version: "0.3.8" },
      { name: "@liebstoeckel/theme", version: "0.3.3" },
    ]);
    expect([...dups.entries()]).toEqual([["@liebstoeckel/engine", ["0.3.10", "0.3.8"]]]);
  });

  test("the same version seen twice (hoisted + nested share) is not a duplicate", () => {
    const dups = duplicateScopeVersions([
      { name: "@liebstoeckel/engine", version: "0.3.10" },
      { name: "@liebstoeckel/engine", version: "0.3.10" },
    ]);
    expect(dups.size).toBe(0);
  });

  test("empty input is clean", () => {
    expect(duplicateScopeVersions([]).size).toBe(0);
  });
});

describe("bunGlobalDir (pure)", () => {
  test("honours BUN_INSTALL, falls back to ~/.bun", () => {
    expect(bunGlobalDir({ BUN_INSTALL: "/opt/bun" })).toBe(join("/opt/bun", "install", "global"));
    expect(bunGlobalDir({ HOME: "/home/u" })).toBe(join("/home/u", ".bun", "install", "global"));
  });
});

describe("exact pins (pure)", () => {
  test("isExactPin tells a pin from a range", () => {
    for (const v of ["0.3.10", "=0.3.10", "1.0.0-rc.1", "1.2.3+build.5"]) expect(isExactPin(v)).toBe(true);
    for (const v of ["^0.3.10", "~0.3.10", ">=0.3", "latest", "0.3", "workspace:*", undefined]) expect(isExactPin(v)).toBe(false);
  });

  test("exactPins finds the pinned scope deps in either field", () => {
    const pkg = {
      dependencies: { "@liebstoeckel/engine": "0.3.10", "@liebstoeckel/theme": "^0.3.4" },
      devDependencies: { "@liebstoeckel/thumbnails": "0.3.10" },
    };
    const names = ["@liebstoeckel/engine", "@liebstoeckel/theme", "@liebstoeckel/thumbnails"];
    expect([...exactPins(pkg, names)]).toEqual([
      ["@liebstoeckel/engine", "0.3.10"],
      ["@liebstoeckel/thumbnails", "0.3.10"],
    ]);
  });

  test("restoreExactPins puts the new exact version back where bun wrote a caret", () => {
    const after = {
      dependencies: { "@liebstoeckel/engine": "^0.4.0", "@liebstoeckel/theme": "^0.4.0", react: "^19.0.0" },
      devDependencies: { "@liebstoeckel/thumbnails": "^0.4.0" },
    };
    const pins = new Map([
      ["@liebstoeckel/engine", "0.3.10"],
      ["@liebstoeckel/thumbnails", "0.3.10"],
    ]);
    const installed = new Map([
      ["@liebstoeckel/engine", "0.4.0"],
      ["@liebstoeckel/thumbnails", "0.4.0"],
    ]);
    const { pkg, restored } = restoreExactPins(after, pins, installed);
    expect(pkg.dependencies).toEqual({ "@liebstoeckel/engine": "0.4.0", "@liebstoeckel/theme": "^0.4.0", react: "^19.0.0" });
    expect(pkg.devDependencies).toEqual({ "@liebstoeckel/thumbnails": "0.4.0" });
    expect(restored).toEqual(["@liebstoeckel/engine", "@liebstoeckel/thumbnails"]);
    expect(after.dependencies["@liebstoeckel/engine"]).toBe("^0.4.0"); // input untouched
  });

  test("a pin with nothing installed is left as bun wrote it", () => {
    const { restored } = restoreExactPins({ dependencies: { "@liebstoeckel/engine": "^0.4.0" } }, new Map([["@liebstoeckel/engine", "0.3.10"]]), new Map());
    expect(restored).toEqual([]);
  });

  test("versionChanges lists what moved, sorted", () => {
    const before = new Map([
      ["@liebstoeckel/theme", "0.3.4"],
      ["@liebstoeckel/engine", "0.3.10"],
    ]);
    const after = new Map([
      ["@liebstoeckel/theme", "0.3.4"],
      ["@liebstoeckel/engine", "0.4.0"],
      ["@liebstoeckel/plugin-poll", "0.4.0"],
    ]);
    expect(versionChanges(before, after)).toEqual(["@liebstoeckel/engine 0.3.10 -> 0.4.0", "@liebstoeckel/plugin-poll (new) -> 0.4.0"]);
  });
});

describe("reportAutoPatches", () => {
  test("prints what update migrated and what still needs a person, as dev does", () => {
    const lines: string[] = [];
    const orig = console.error;
    console.error = (...a: unknown[]) => void lines.push(a.join(" "));
    try {
      reportAutoPatches({
        applied: [{ id: "0003-scaffold-tooling-files", file: "removed build.ts", reason: "the CLI builds" }],
        hinted: [{ id: "0003-scaffold-tooling-files", reference: "references/migrations/0003-scaffold-tooling-files.md", reason: "the CLI builds", details: ["server.ts differs from the scaffold"] }],
        warnings: [],
      });
    } finally {
      console.error = orig;
    }
    expect(lines[0]).toBe("↻ migrated removed build.ts (0003-scaffold-tooling-files): the CLI builds");
    expect(lines[1]).toContain("⚠ migration needed (0003-scaffold-tooling-files)");
    expect(lines[2]).toBe("    server.ts differs from the scaffold");
  });
});

describe("upgradeNotes (pure)", () => {
  const url = (m: number) => `https://docs.liebstoeckel.app/guides/upgrading-to-0-${m}/`;
  test("links the page of each minor the engine crosses, in order", () => {
    expect(upgradeNotes(["@liebstoeckel/engine 0.4.1 -> 0.5.0"])).toEqual([`moving to 0.5: what changed and what to check: ${url(5)}`]);
    expect(upgradeNotes(["@liebstoeckel/cli 0.3.12 -> 0.5.0", "@liebstoeckel/engine 0.3.12 -> 0.5.0"])).toEqual([
      `moving to 0.4: what changed and what to check: ${url(4)}`,
      `moving to 0.5: what changed and what to check: ${url(5)}`,
    ]);
    expect(upgradeNotes(["@liebstoeckel/engine 0.3.10 -> 0.4.0"])).toEqual([`moving to 0.4: what changed and what to check: ${url(4)}`]);
  });

  test("an engine new to the deck links the page of the minor it lands on", () => {
    expect(upgradeNotes(["@liebstoeckel/engine (new) -> 0.5.0"])).toEqual([`moving to 0.5: what changed and what to check: ${url(5)}`]);
  });

  test("nothing for a patch, another package, or a minor without a page", () => {
    expect(upgradeNotes(["@liebstoeckel/engine 0.5.0 -> 0.5.1"])).toEqual([]);
    expect(upgradeNotes(["@liebstoeckel/components 0.3.4 -> 0.5.0"])).toEqual([]);
    expect(upgradeNotes(["@liebstoeckel/engine 0.5.1 -> 0.6.0"])).toEqual([]);
    expect(upgradeNotes([])).toEqual([]);
  });
});
