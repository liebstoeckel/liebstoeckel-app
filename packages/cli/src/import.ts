// `liebstoeckel import <file.pptx>`: a presentation file as a deck. A new deck is
// scaffolded like `new` (as ./<name>, or under --dir <parent>); a file exported from a deck
// goes back into that deck (--dir <deck>, or the deck in the current folder), changing only
// what was edited in the file since the export. It never merges into a deck the file did
// not come from and never overwrites a folder: those refuse with `deck_mismatch` and
// `exists`. `--dry` lists what it would write, change and remove, and writes nothing.

import { defineCommand } from "citty";
import { existsSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, extname, join, resolve } from "node:path";
import { CliError, fail, usageError, wantsJson, withLogToStderr } from "./output";
import { deckFiles, VALID_NAME } from "./new";
import type { SlideRenderer } from "@liebstoeckel/pptx/cli";

/** A folder that holds a deck: an entry, or a manifest that names the engine. */
export function isDeck(dir: string): boolean {
  if (!existsSync(dir) || !statSync(dir).isDirectory()) return false;
  if (existsSync(join(dir, "main.tsx"))) return true;
  try {
    const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as { dependencies?: Record<string, string> };
    return !!pkg.dependencies?.["@liebstoeckel/engine"];
  } catch {
    return false;
  }
}

/** A deck name from a file's stem: lower case, digits and hyphens. */
export function slugOfStem(file: string): string {
  const stem = basename(file, extname(file));
  const slug = stem
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64)
    .replace(/-+$/, "");
  return VALID_NAME.test(slug) ? slug : "imported-deck";
}

/** The `^<version>` of a package as it resolves from `from`, or `fallback`. */
function rangeOf(name: string, from: string, fallback: string): string {
  try {
    let dir = dirname(Bun.resolveSync(name, from));
    for (let i = 0; i < 8 && dir !== dirname(dir); i++) {
      const pj = join(dir, "package.json");
      if (existsSync(pj)) {
        const p = JSON.parse(readFileSync(pj, "utf8")) as { name?: string; version?: string };
        if (p.name === name) return p.version && p.version !== "0.0.0" ? `^${p.version}` : fallback;
      }
      dir = dirname(dir);
    }
  } catch {
    // not resolvable from here
  }
  return fallback;
}

/** The deck's version-control ignores: the scaffold's, keeping the carried parts tracked
 *  (a later export puts them back into the file). */
const GITIGNORE = `node_modules/
dist/
*.tgz
.env
.env.*
.liebstoeckel/*
!.liebstoeckel/pptx/
`;

export type Target = { kind: "new"; dir: string; name: string } | { kind: "update"; dir: string };

export function targetOf(file: string, args: { name?: string; dir?: string }): Target {
  const name = args.name ?? slugOfStem(file);
  if (args.name !== undefined && !VALID_NAME.test(args.name)) throw usageError(`invalid deck name "${args.name}", use lower-case letters, digits and hyphens`);
  if (args.name === undefined) {
    if (args.dir && isDeck(resolve(args.dir))) return { kind: "update", dir: resolve(args.dir) };
    if (!args.dir && isDeck(process.cwd())) return { kind: "update", dir: process.cwd() };
  }
  return { kind: "new", dir: join(resolve(args.dir ?? "."), name), name };
}

export const importCommand = defineCommand({
  meta: {
    name: "import",
    description: "import a .pptx as a new deck, or back into the deck it was exported from",
  },
  args: {
    file: { type: "positional", required: false, description: "the .pptx file", valueHint: "file.pptx" },
    name: { type: "string", description: "name of the new deck (default: the file's name)", valueHint: "name" },
    dir: { type: "string", description: "parent folder of the new deck, or the deck the file was exported from", valueHint: "dir" },
    brand: { type: "string", description: "a new deck's brand: a bundled brand, or `nearest` (default: a proposal from the file's theme)", valueHint: "brand" },
    install: {
      type: "boolean",
      default: true,
      description: "install a new deck's dependencies with the CLI's own Bun",
      negativeDescription: "do not install the dependencies",
    },
    dry: { type: "boolean", description: "list what the import would write, change and remove; write nothing" },
    json: { type: "boolean", description: "print one JSON document (default when stdout is not a terminal)" },
  },
  async run({ args }) {
    const json = wantsJson(args.json as boolean | undefined);
    try {
      const file = args.file as string | undefined;
      if (!file) throw usageError("usage: liebstoeckel import <file.pptx> [--name <name>] [--dir <parent|deck>] [--brand <brand|nearest>] [--dry] [--no-install] [--json]", "pass the .pptx file to import");
      const target = targetOf(file, { name: args.name as string | undefined, dir: args.dir as string | undefined });
      if (target.kind === "update" && args.brand) throw usageError("--brand applies to a new deck; a deck keeps its own brand when a file goes back into it");
      await runImport(file, target, { brand: args.brand as string | undefined, dry: !!args.dry, install: args.install !== false, json });
    } catch (e) {
      fail(json, await asCliError(e));
    }
  },
});

/** Headless Chromium over the deck, or null when none is installed. */
async function deckRenderer(dir: string): Promise<SlideRenderer | null> {
  const { chromiumRenderer, resolveDeckHtml, withLogToStderr } = await import("@liebstoeckel/thumbnails/cli");
  return chromiumRenderer(async () => (await withLogToStderr(true, () => resolveDeckHtml(dir))).html);
}

async function asCliError(e: unknown): Promise<unknown> {
  const { PptxImportError } = await import("@liebstoeckel/pptx/cli");
  if (e instanceof PptxImportError) {
    const exit = e.code === "unknown_brand" ? 2 : 1;
    return new CliError(e.message, { code: e.code, hint: e.hint, exit, ...(e.details ? { details: e.details } : {}) });
  }
  return e;
}

/** The import's whole plan for a deck folder, the scaffold and the registry charts
 *  included, and the files it adds, changes and removes; written only when `write`. */
export async function importDeck(file: string, target: Target, opts: { brand?: string; write: boolean; deckcraft?: string | null; renderer?: SlideRenderer | null }) {
  const { planImport, applyPlan, planFiles } = await import("@liebstoeckel/pptx/cli");
  // An edit of a drawn slide's words is taken only once the deck, built with it, shows it:
  // headless Chromium looks (null without one, and such an edit is then reported).
  const renderer = target.kind === "update" && opts.renderer !== null ? (opts.renderer ?? (await deckRenderer(target.dir))) : null;
  const plan = await planImport({ file, target, ...(opts.brand ? { brand: opts.brand } : {}), ...(opts.deckcraft !== undefined ? { deckcraft: opts.deckcraft } : {}), renderer });

  if (target.kind === "new") {
    // The scaffold's files under the import's own: package.json, index.html, .gitignore.
    const brand = plan.report.brand;
    const proposal = plan.write.get(`brands/${brand.name}.ts`);
    const base = deckFiles(target.name, brand.name, deckRanges(), typeof proposal === "string" ? { name: brand.name, source: proposal } : undefined);
    delete base["slides/01-intro.tsx"];
    delete base["main.tsx"];
    base[".gitignore"] = GITIGNORE;
    const pkg = JSON.parse(base["package.json"]!) as { dependencies: Record<string, string> };
    pkg.dependencies["@liebstoeckel/components"] = rangeOf("@liebstoeckel/components", import.meta.path, "*");
    const vendored = await vendorCharts(plan.chartItems, target.dir, false);
    for (const [path, content] of vendored.files) plan.write.set(path, content);
    for (const dep of vendored.dependencies) pkg.dependencies[dep] ??= rangeOf(dep, Bun.resolveSync("@liebstoeckel/components", import.meta.path), "latest");
    // The open faces the imported brand falls back to.
    for (const [dep, range] of Object.entries(plan.dependencies)) pkg.dependencies[dep] ??= range;
    base["package.json"] = `${JSON.stringify(pkg, null, 2)}\n`;
    for (const [path, content] of Object.entries(base)) if (!plan.write.has(path)) plan.write.set(path, content);
  } else {
    const vendored = await vendorCharts(plan.chartItems, target.dir, true);
    for (const [path, content] of vendored.files) plan.write.set(path, content);
    if (vendored.dependencies.length) {
      const pj = join(target.dir, "package.json");
      const pkg = JSON.parse(readFileSync(pj, "utf8")) as { dependencies?: Record<string, string> };
      const deps = (pkg.dependencies ??= {});
      let changed = false;
      for (const dep of vendored.dependencies) {
        if (deps[dep]) continue;
        deps[dep] = rangeOf(dep, Bun.resolveSync("@liebstoeckel/components", import.meta.path), "latest");
        changed = true;
      }
      if (changed) plan.write.set("package.json", `${JSON.stringify(pkg, null, 2)}\n`);
    }
  }

  const files = planFiles(plan, target.dir);
  if (opts.write) {
    applyPlan(plan, target.dir);
    if (target.kind === "new") await (await import("./trust")).trustDeck(target.dir);
  }
  return { plan, files };
}

async function runImport(file: string, target: Target, opts: { brand?: string; dry: boolean; install: boolean; json: boolean }): Promise<void> {
  const { reportLines } = await import("@liebstoeckel/pptx/cli");
  process.stderr.write(`▶  importing ${basename(file)} → ${target.kind === "new" ? `new deck ${target.dir}` : target.dir}\n`);
  const { plan, files } = await withLogToStderr(opts.json, () => importDeck(file, target, { ...(opts.brand ? { brand: opts.brand } : {}), write: !opts.dry }));
  if (opts.dry) {
    if (opts.json) console.log(JSON.stringify({ ...plan.report, dry: true, slides: plan.report.slides, plan: plan.slides, files }));
    else {
      for (const line of reportLines(plan.report)) console.log(line);
      console.log(`\n   would ${target.kind === "new" ? "create" : "update"} ${target.dir}:`);
      for (const f of files.add) console.log(`     add     ${f}`);
      for (const f of files.change) console.log(`     change  ${f}`);
      for (const f of files.remove) console.log(`     remove  ${f}`);
      console.log(`\n   (dry run, nothing written)`);
    }
    return;
  }

  let installed = false;
  if (opts.install && (target.kind === "new" || plan.write.has("package.json"))) {
    process.stderr.write(`   installing the dependencies (liebstoeckel install)\n`);
    const { runInstall } = await import("./install");
    installed = await runInstall(target.dir);
    if (!installed) {
      throw new CliError(`the deck is ${target.kind === "new" ? "created" : "updated"}, but its dependencies did not install (see above)`, { code: "install_failed", hint: `once the registry is reachable: liebstoeckel install --dir ${target.dir}` });
    }
  }
  if (opts.json) console.log(JSON.stringify({ ...plan.report, files, installed }));
  else {
    for (const line of reportLines(plan.report)) console.log(line);
    console.log(`\n   ${files.add.length} added, ${files.change.length} changed, ${files.remove.length} removed in ${target.dir}`);
    console.log(`\n   next:`);
    if (!installed && target.kind === "new") console.log(`     liebstoeckel install --dir ${target.dir}`);
    console.log(`     liebstoeckel dev --dir ${target.dir}`);
    console.log(`     liebstoeckel export --dir ${target.dir} --format pptx\n`);
  }
}

/** Framework ranges for a new deck, resolved like the scaffold's. */
function deckRanges() {
  return {
    engine: rangeOf("@liebstoeckel/engine", import.meta.path, "*"),
    theme: rangeOf("@liebstoeckel/theme", import.meta.path, "*"),
    cli: rangeOf("@liebstoeckel/cli", import.meta.path, "*"),
    ...(() => {
      const r = rangeOf("react", import.meta.path, "");
      return r ? { react: r } : {};
    })(),
  };
}

/** The registry charts the slides use, as the deck's own source (as `add` writes them);
 *  a file the deck already has is left as it is. */
async function vendorCharts(items: string[], dir: string, keepExisting: boolean): Promise<{ files: Map<string, string>; dependencies: string[] }> {
  const files = new Map<string, string>();
  if (!items.length) return { files, dependencies: [] };
  const { resolveScaffold, localTransport } = await import("./add");
  const { REGISTRY_ROOT } = await import("@liebstoeckel/registry");
  const plan = await resolveScaffold(localTransport(REGISTRY_ROOT), items);
  for (const f of plan.files) if (!keepExisting || !existsSync(join(dir, f.target))) files.set(f.target, f.content);
  return { files, dependencies: plan.npmDependencies };
}
