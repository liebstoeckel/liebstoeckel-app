import { defineCommand } from "citty";
import { resolveChromium, systemChromiumCandidates, playwrightCoreVersion } from "@liebstoeckel/thumbnails";
import { bunBin, bunVersionError, requiredBunRange } from "./bun";
import { loadConfig, saveConfig, CONFIG_FILE } from "./config";
import { cliVersion } from "./skill";
import { cachedLatestVersion, deckEngineVersion, engineBehindSkill, installedSkillVersion, isNewer } from "./update";
import { neededMigrations, type MigrationStatus } from "./migrations";
import {
  checkServePlugins,
  describePluginProblem,
  pluginProblemFix,
  type PluginProblem,
} from "@liebstoeckel/dev-server/serve-plugins";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { CliError, fail, wantsJson } from "./output";
import { bunRuntime, bunRuntimeFrom, esbuildRuntime, type BunRuntime, type EsbuildRuntime } from "./runtime";
import { currentAgent, describeAgent, type AgentDetection } from "./agent";

/** Resolve a Chrome/Chromium path through the same order builds use, or null. */
function findChromium(): string | null {
  try {
    return resolveChromium();
  } catch {
    return null;
  }
}

export interface DoctorReport {
  /** `source` is `pinned` when the CLI runs on the Bun pinned in its package.json
   *  (an `@oven/bun-*` package, which the `liebstoeckel` command starts), `other`
   *  when something started it on another Bun. */
  bun: { version: string; required: string; ok: boolean } & Omit<BunRuntime, "version">;
  esbuild: EsbuildRuntime;
  chromium: { path: string | null; ok: boolean };
  /** CLI staleness from the CACHED registry check (never a live lookup here,
   *  doctor stays network-free): `latestKnown` is null with no or a failed
   *  cache. Agents gate on `updateAvailable` and suggest `liebstoeckel update`. */
  cli: { version: string; latestKnown: string | null; updateAvailable: boolean };
  configFile: string;
  /** Who runs the CLI: an agent detected from the environment (or named by
   *  `--as` / LIEBSTOECKEL_AGENT), or a person. */
  agent: AgentDetection;
}

/** Pure: assemble the environment report from the raw probes (unit-tested). */
export function buildReport(parts: {
  bunVersion: string;
  bunRange: string;
  chromium: string | null;
  cliVersion: string;
  latestKnown: string | null;
  bunPath?: string;
  bunPinned?: string | null;
  esbuild?: EsbuildRuntime;
  agent?: AgentDetection;
}): DoctorReport {
  const { version: _version, ...runtime } = bunRuntimeFrom({
    version: parts.bunVersion,
    execPath: parts.bunPath ?? bunBin,
    pinned: parts.bunPinned ?? null,
  });
  return {
    bun: {
      version: parts.bunVersion,
      required: parts.bunRange,
      ok: bunVersionError(parts.bunVersion, parts.bunRange, bunBin) === null,
      ...runtime,
    },
    esbuild: parts.esbuild ?? { version: null, package: null, binaryPath: null },
    chromium: { path: parts.chromium, ok: parts.chromium !== null },
    cli: {
      version: parts.cliVersion,
      latestKnown: parts.latestKnown,
      updateAvailable: isNewer(parts.latestKnown, parts.cliVersion),
    },
    configFile: CONFIG_FILE,
    agent: parts.agent ?? { agent: false },
  };
}

/** The deck's engine against the agent skill: `held` when the deck runs an older engine
 *  minor than this CLI's skill, so the installed skill was kept at its version. */
export interface SkillReport {
  installed: string | null;
  cli: string;
  deckEngine: string | null;
  held: boolean;
  code?: "engine_behind_skill";
  hint?: string;
}

/** Pure: the skill part of the report (unit-tested). */
export function skillReport(parts: { installed: string | null; cliVersion: string; deckEngine: string | null }): SkillReport {
  const held = parts.deckEngine !== null && engineBehindSkill(parts.deckEngine, parts.cliVersion);
  return {
    installed: parts.installed,
    cli: parts.cliVersion,
    deckEngine: parts.deckEngine,
    held,
    ...(held
      ? {
          code: "engine_behind_skill" as const,
          hint: `the deck runs engine ${parts.deckEngine}; the agent skill of CLI ${parts.cliVersion} describes newer features, so the skill was kept as it is. Run \`liebstoeckel update\` in the deck.`,
        }
      : {}),
  };
}

/** Exit code for the diagnostic path (unit-tested). Non-zero only when a hard
 *  requirement is unmet: Bun is hard, Chromium is optional (`build` skips
 *  thumbnails without it), so a missing browser reports but does not fail. */
export function diagnosticExitCode(report: DoctorReport): number {
  return report.bun.ok ? 0 : 1;
}

/** Pure: the Bun and esbuild lines of the prose report (unit-tested). */
export function runtimeLines(report: DoctorReport): string[] {
  const { bun, esbuild } = report;
  const lines = [
    bun.source === "pinned"
      ? `${bun.ok ? "✓" : "✗"} Bun ${bun.version}, the CLI's pinned Bun (${bun.package})`
      : `${bun.ok ? "✓" : "✗"} Bun ${bun.version} (needs ${bun.required}) at ${bun.path}`,
  ];
  if (bun.source === "other" && bun.pinned) {
    lines.push(`⚠ not the CLI's pinned Bun ${bun.pinned}: this run bypassed the \`liebstoeckel\` command (for example \`bun src/cli.ts\`)`);
  }
  lines.push(
    esbuild.version === null
      ? "✗ esbuild not found, reinstall the CLI"
      : esbuild.binaryPath
        ? `✓ esbuild ${esbuild.version} (ESBUILD_BINARY_PATH=${esbuild.binaryPath})`
        : esbuild.package
          ? `✓ esbuild ${esbuild.version} (${esbuild.package})`
          : `✗ esbuild ${esbuild.version}, but its native binary package is not installed; reinstall with optional dependencies`,
  );
  return lines;
}

/** Prose lines for Bun plugins in bunfig.toml that the build no longer runs: one
 *  per problem, each with the fix, so an author (or their agent) learns it before
 *  `dev` does. */
export function pluginProblemLines(deckDir: string, problems: PluginProblem[]): string[] {
  return problems.map((p) => `✗ ${describePluginProblem(p)}; ${pluginProblemFix(deckDir)}`);
}

/** The shell-out that installs Playwright's Chromium. Pinned two ways: the Bun
 *  interpreter is `bunBin` (the one running this CLI), and `playwright@<version>`
 *  matches the `playwright-core` the capturer resolves browsers through. An
 *  unpinned `playwright install` would fetch registry-latest and drop a revision
 *  `chromium.executablePath()` can't find (a "successful" install that still fails). */
export function installChromiumArgs(): string[] {
  return [bunBin, "x", `playwright@${playwrightCoreVersion}`, "install", "chromium"];
}

/** Install Playwright's Chromium (the capturer launches via playwright-core).
 *  Streams progress; returns success. */
async function installChromium(json: boolean): Promise<boolean> {
  const proc = Bun.spawn(installChromiumArgs(), {
    stdin: "inherit",
    // In JSON mode stdout is reserved for the one result document, so the
    // installer's progress goes to stderr (fd 2).
    stdout: json ? 2 : "inherit",
    stderr: "inherit",
  });
  return (await proc.exited) === 0;
}

export const doctorCommand = defineCommand({
  meta: { name: "doctor", description: "check the build environment (Bun, Chromium) and optionally install Chromium" },
  args: {
    "install-chromium": {
      type: "boolean",
      description: "download Playwright's Chromium and record it for future builds",
    },
    json: { type: "boolean", description: "machine-readable JSON output (default when piped)" },
    dir: { type: "string", description: "deck directory to check for scaffold migrations (default: cwd)" },
  },
  async run({ args }) {
    const json = wantsJson(args.json);

    if (args["install-chromium"]) {
      // Skip if a usable browser is already resolvable, so a re-run is a no-op.
      let path = findChromium();
      if (!path) {
        if (!json) console.error("Installing Chromium via Playwright…");
        const ok = await installChromium(json);
        if (!ok) {
          fail(
            json,
            new CliError("Chromium install failed", {
              code: "install_failed",
              hint: "check the installer's output above, or install Chrome or Chromium yourself and set LIEBSTOECKEL_CHROMIUM to it",
            }),
          );
        }
        path = findChromium();
      }
      if (path) await saveConfig({ chromium: path });
      if (json) console.log(JSON.stringify({ ok: !!path, chromium: path, configFile: CONFIG_FILE }));
      else console.error(path ? `✓ Chromium ready: ${path}\n  recorded in ${CONFIG_FILE}` : "Chromium still not found after install.");
      process.exit(path ? 0 : 1);
    }

    const bun = await bunRuntime();
    const report = buildReport({
      bunVersion: Bun.version,
      bunPath: bun.path,
      bunPinned: bun.pinned,
      esbuild: esbuildRuntime(),
      bunRange: await requiredBunRange(),
      chromium: findChromium(),
      cliVersion: await cliVersion(),
      latestKnown: await cachedLatestVersion(),
      agent: currentAgent(),
    });
    const stored = (await loadConfig()).chromium;

    // Scaffold migrations for the targeted deck (cwd or --dir, the uniform
    // deck-targeting convention every command follows).
    // Read-only here: doctor diagnoses, `liebstoeckel dev` is what auto-patches.
    const deckDir = resolve(args.dir ?? ".");
    const inDeck = existsSync(join(deckDir, "index.html"));
    const { migrations, warnings: migrationWarnings } = inDeck
      ? neededMigrations(deckDir)
      : { migrations: [] as MigrationStatus[], warnings: [] as string[] };
    // Bun plugins the deck's bunfig.toml still lists that the build core does
    // not run (the ones the scaffold wrote are ignored); read only, never imported.
    const pluginProblems: PluginProblem[] = inDeck ? checkServePlugins(deckDir) : [];
    const skill = skillReport({
      installed: await installedSkillVersion(deckDir),
      cliVersion: report.cli.version,
      deckEngine: inDeck ? await deckEngineVersion(deckDir) : null,
    });

    // On a miss, show where we actually looked: turns "not found" from a dead
    // end into something a user (or agent) can act on.
    const probed = report.chromium.ok ? undefined : systemChromiumCandidates();

    if (json) {
      console.log(JSON.stringify({ ...report, skill, migrations, migrationWarnings, pluginProblems, storedChromium: stored ?? null, ...(probed ? { probedCandidates: probed } : {}) }));
    } else {
      const ok = (b: boolean) => (b ? "✓" : "✗");
      for (const line of runtimeLines(report)) console.error(line);
      console.error(
        report.chromium.ok
          ? `${ok(true)} Chromium ${report.chromium.path}`
          : `${ok(false)} Chromium not found, run \`liebstoeckel doctor --install-chromium\` or set LIEBSTOECKEL_CHROMIUM\n` +
              `    (only \`export\`/\`thumbs\` require it; \`build\` skips thumbnails without it)`,
      );
      if (probed) {
        console.error(`    looked in:`);
        for (const p of probed) console.error(`      ${p}`);
      }
      console.error(
        report.cli.updateAvailable
          ? `↑ CLI ${report.cli.version} (${report.cli.latestKnown} is available, run \`liebstoeckel update\`)`
          : `${ok(true)} CLI ${report.cli.version}${report.cli.latestKnown ? " (latest known)" : ""}`,
      );
      if (skill.held) console.error(`⚠ ${skill.hint}`);
      for (const line of pluginProblemLines(deckDir, pluginProblems)) console.error(line);
      for (const w of migrationWarnings) console.error(`⚠ ${w}`);
      for (const m of migrations) {
        if (!m.needed) continue;
        const how = m.autoPatchable
          ? "`liebstoeckel dev` applies it automatically"
          : `apply it per the skill guide ${m.reference}`;
        console.error(`↻ migration needed (${m.id}): ${m.reason}; ${how}, or opt out via package.json liebstoeckel.migrationOptOut`);
        for (const d of m.details ?? []) console.error(`    ${d}`);
      }
      console.error(`  ${describeAgent(report.agent)}`);
      console.error(`  config: ${CONFIG_FILE}`);
    }

    // Exit non-zero so an agent/CI can gate on the check (the umbrella's preflight
    // already enforces Bun before any command, so this is belt-and-suspenders for
    // direct/programmatic use).
    const code = diagnosticExitCode(report);
    if (code) process.exit(code);
  },
});
