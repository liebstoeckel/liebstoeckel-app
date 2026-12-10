import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

// The package sits below the CLI: the CLI may import it, never the other way round, and of
// the dev server it may use only the hand editor's source reader (`@liebstoeckel/dev-server/edit`).
// The `./spec` entry also runs in the browser (the dashboard and the gallery write deck sources
// with it), so its graph must reach for neither `bun` nor a Node builtin.

const SRC = resolve(import.meta.dir);

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === "fixtures" ? [] : sources(path);
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
}

const imports = (file: string) => new Bun.Transpiler({ loader: file.endsWith("x") ? "tsx" : "ts" }).scanImports(readFileSync(file, "utf-8")).map((i) => i.path);

function outsideRule(specifier: string): boolean {
  if (specifier === "@liebstoeckel/cli" || specifier.startsWith("@liebstoeckel/cli/")) return true;
  // The package never launches a browser (the export hands it a renderer), never reaches
  // into the private bench, and uses other packages only through their public entries.
  if (/^(playwright|playwright-core)(\/|$)/.test(specifier)) return true;
  if (/(^|\/)scripts\//.test(specifier)) return true;
  if (/^@liebstoeckel\/[^/]+\/src\//.test(specifier)) return true;
  return specifier.startsWith("@liebstoeckel/dev-server") && specifier !== "@liebstoeckel/dev-server/edit";
}

function graph(entry: string): string[] {
  const seen = new Set<string>();
  const queue = [entry];
  while (queue.length) {
    const file = queue.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    for (const spec of imports(file)) {
      if (!spec.startsWith(".")) continue;
      const base = resolve(dirname(file), spec);
      const next = [base, `${base}.ts`, `${base}.tsx`, join(base, "index.ts")].find((c) => existsSync(c) && statSync(c).isFile());
      if (next) queue.push(next);
    }
  }
  return [...seen];
}

describe("the package's imports", () => {
  test("the rule refuses a browser driver, the bench and deep paths", () => {
    for (const s of ["playwright-core", "playwright", "playwright/test", "../../../scripts/pptx-bench/walk/plan", "@liebstoeckel/build/src/core/build.ts"]) expect(outsideRule(s)).toBe(true);
    for (const s of ["@liebstoeckel/build", "@liebstoeckel/dev-server/edit", "./walk/plan"]) expect(outsideRule(s)).toBe(false);
  });

  test("never the CLI, and of the dev server only its source reader", () => {
    const hits = sources(SRC).flatMap((file) => imports(file).filter(outsideRule).map((s) => `${file}: ${s}`));
    expect(hits).toEqual([]);
  });

  test("the deck source writers stay free of Bun and Node", () => {
    const hits = graph(join(SRC, "spec/index.ts")).flatMap((file) => imports(file).filter((s) => s === "bun" || s.startsWith("bun:") || s.startsWith("node:")).map((s) => `${file}: ${s}`));
    expect(hits).toEqual([]);
  });

  test("every public entry exists", () => {
    const pkg = JSON.parse(readFileSync(join(SRC, "../package.json"), "utf-8")) as { exports: Record<string, string> };
    for (const target of Object.values(pkg.exports)) expect(existsSync(join(SRC, "..", target))).toBe(true);
  });
});
