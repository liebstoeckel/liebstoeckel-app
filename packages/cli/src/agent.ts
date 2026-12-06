// Who runs the CLI: a person, or an agent (Claude Code, Codex, ...) on their
// behalf. A capability of its own so any command can ask; the first user is the
// live presence of `dev --live`, later ones may behave differently for agents.
//
// Detection reads environment markers that agents set in the shells they spawn.
// It is a hint, not an identity: anything in the process tree can set or unset
// these variables, so nothing here may gate access. `--as "<name>"` (or
// LIEBSTOECKEL_AGENT) names an agent that sets nothing, and `--as person`
// corrects a wrong guess.
//
// Why our own list and not @vercel/detect-agent: that package reads
// `process.env` only (no env to test against), is async (it probes the file
// system for Devin), has no opt-out value, does not read `AGENT`, returns slugs
// instead of names, and counts CURSOR_TRACE_ID, which Cursor also sets in a
// person's own editor terminal. The list below is short and each entry links to
// the agent's own documentation or source.

/** What `detectAgent` found. `via` names the marker that decided it: an
 *  environment variable, or `--as`. A person carries `via` only when something
 *  said so (an override or an opt-out), never for "no marker found". */
export type AgentDetection =
  | { agent: true; name: string; via: string }
  | { agent: false; via?: string };

/** The env var that carries an override, and that `--as` is copied into so
 *  processes the CLI starts see the same choice. */
export const AGENT_OVERRIDE_ENV = "LIEBSTOECKEL_AGENT";

/** The value of `--as` / LIEBSTOECKEL_AGENT that forces a person. */
export const PERSON = "person";

type Env = Record<string, string | undefined>;

interface Marker {
  /** Display name of the agent. */
  name: string;
  /** Variables any of which marks the agent. */
  vars: string[];
}

/** Per-agent markers, checked before the generic ones because they name the
 *  agent for certain. In order; the first set variable wins. */
export const AGENT_MARKERS: readonly Marker[] = [
  // "Set to 1 in subprocesses Claude Code spawns (Bash and PowerShell tools,
  // tmux sessions, hook commands, ...). IDE extensions also set this in their
  // integrated terminals." So a person typing in such a terminal reads as
  // Claude Code; `--as person` (or AI_AGENT=0) corrects that.
  // https://code.claude.com/docs/en/env-vars
  { name: "Claude Code", vars: ["CLAUDECODE"] },
  // Codex injects CODEX_THREAD_ID and CODEX_SESSION_ID into every shell tool
  // command, and CODEX_SANDBOX when the command runs sandboxed ("seatbelt" on
  // macOS). Deliberately not a CODEX_* prefix: CODEX_HOME and others are
  // settings people export themselves.
  // https://github.com/openai/codex/blob/main/codex-rs/core/src/exec_env.rs
  // https://github.com/openai/codex/blob/main/codex-rs/core/src/spawn.rs
  { name: "Codex", vars: ["CODEX_THREAD_ID", "CODEX_SESSION_ID", "CODEX_SANDBOX"] },
  // "Use the CURSOR_AGENT environment variable in your shell config to detect
  // when [the agent] is running", from the agent's terminal tool page (the
  // Cursor docs now serve it under the Grok Build name, same variable).
  // https://cursor.com/docs/agent/terminal
  { name: "Cursor", vars: ["CURSOR_AGENT"] },
  // "When run_shell_command executes a command, it sets the GEMINI_CLI=1
  // environment variable in the subprocess's environment."
  // https://geminicli.com/docs/tools/shell/
  { name: "Gemini CLI", vars: ["GEMINI_CLI"] },
];

/** The generic markers, after the per-agent ones. AI_AGENT is the variable the
 *  agents converged on (Claude Code, VS Code Copilot, OpenCode, pi and others set
 *  it; value format `^[A-Za-z0-9_-]{1,64}$`, starting with the agent's slug, e.g.
 *  `claude-code_2-1-337_agent`); AGENT is its older, looser form, read as a
 *  fallback (Amp sets `AGENT=amp`).
 *  https://github.com/agentsmd/agents.md/issues/136 */
export const GENERIC_MARKERS = ["AI_AGENT", "AGENT"] as const;

/** Slug prefixes of AI_AGENT / AGENT values with their display names, longest
 *  first where one prefixes another. An unknown value is shown as it is. */
const SLUGS: readonly [string, string][] = [
  ["claude-code", "Claude Code"],
  ["claude_code", "Claude Code"],
  ["github-copilot", "GitHub Copilot"],
  ["github_copilot", "GitHub Copilot"],
  ["copilot", "GitHub Copilot"],
  ["codex", "Codex"],
  ["cursor", "Cursor"],
  ["gemini", "Gemini CLI"],
  ["opencode", "OpenCode"],
  ["openhands", "OpenHands"],
  ["amp", "Amp"],
  ["hermes", "Hermes"],
  ["pi", "pi"],
];

const FALSY = new Set(["0", "false", "no", "off"]);
const TRUTHY = new Set(["1", "true", "yes", "on"]);

/** Set: not empty after trimming, and not a falsy word. */
const isSet = (v: string | undefined): v is string => !!v && v.trim() !== "" && !FALSY.has(v.trim().toLowerCase());

/** A name from a generic marker's value: a known slug's display name, or the
 *  value itself (cut to the standard's character set and length), or "Agent"
 *  for a bare truthy value. */
export function agentName(value: string): string {
  const v = value.trim();
  if (TRUTHY.has(v.toLowerCase())) return "Agent";
  const lower = v.toLowerCase();
  for (const [slug, name] of SLUGS) {
    if (lower === slug || lower.startsWith(`${slug}_`) || lower.startsWith(`${slug}-`) || lower.startsWith(`${slug}@`)) return name;
  }
  const clean = v.replace(/[^A-Za-z0-9 _.@-]/g, "").slice(0, 64).trim();
  return clean || "Agent";
}

/** Who runs this process, from its environment and an optional `--as` value.
 *  Order: the override (`as`, then LIEBSTOECKEL_AGENT; `person` forces a person),
 *  a falsy generic marker (`AI_AGENT=0` and the like: an opt-out that wins over
 *  everything detected), the per-agent markers, the generic ones. Nothing set is
 *  a person. Pure: pass the env to test against. */
export function detectAgent(env: Env = process.env, opts: { as?: string } = {}): AgentDetection {
  const overrides: [string, string | undefined][] = [
    ["--as", opts.as],
    [AGENT_OVERRIDE_ENV, env[AGENT_OVERRIDE_ENV]],
  ];
  for (const [via, raw] of overrides) {
    const v = raw?.trim();
    if (!v) continue;
    if (v.toLowerCase() === PERSON) return { agent: false, via };
    return { agent: true, name: v, via };
  }

  for (const key of GENERIC_MARKERS) {
    const v = env[key]?.trim();
    if (v && FALSY.has(v.toLowerCase())) return { agent: false, via: key };
  }

  for (const marker of AGENT_MARKERS) {
    for (const key of marker.vars) if (isSet(env[key])) return { agent: true, name: marker.name, via: key };
  }

  for (const key of GENERIC_MARKERS) {
    const v = env[key];
    if (isSet(v)) return { agent: true, name: agentName(v), via: key };
  }

  return { agent: false };
}

/** `--as` as given on this run's command line, set by the CLI's entry. */
let asFlag: string | undefined;

/** Record this run's `--as` value. The entry also copies it into
 *  LIEBSTOECKEL_AGENT, so processes the CLI starts see the same choice. */
export function setAgentFlag(value: string | undefined): void {
  asFlag = value;
  if (value !== undefined) process.env[AGENT_OVERRIDE_ENV] = value;
}

/** Who runs this CLI process (the `--as` flag included). */
export function currentAgent(): AgentDetection {
  return detectAgent(process.env, { as: asFlag });
}

/** One line for people: who runs the CLI and how that was decided. */
export function describeAgent(d: AgentDetection): string {
  if (d.agent) {
    const how = d.via === "--as" ? "named by --as" : `detected from ${d.via}`;
    return `run by ${d.name} (${how}; \`--as person\` if that is wrong)`;
  }
  if (d.via === "--as" || d.via === AGENT_OVERRIDE_ENV) return `run by a person (set by ${d.via})`;
  if (d.via) return `run by a person (${d.via} opts out)`;
  return 'run by a person (no agent marker; an agent that sets none can pass `--as "<name>"`)';
}

/** Take the global `--as <name>` / `--as=<name>` out of argv (before any `--`).
 *  Returns the remaining arguments and the value; a missing value is reported as
 *  `error`. The last `--as` wins. */
export function extractAsFlag(argv: string[]): { argv: string[]; as?: string; error?: string } {
  const rest: string[] = [];
  let as: string | undefined;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "--") {
      rest.push(...argv.slice(i));
      break;
    }
    if (a === "--as") {
      const next = argv[i + 1];
      if (next === undefined || next.startsWith("-") || next.trim() === "") {
        return { argv, error: '--as needs a name, for example `--as "Codex"`, or `--as person`' };
      }
      as = next;
      i++;
      continue;
    }
    if (a.startsWith("--as=")) {
      const v = a.slice("--as=".length);
      if (v.trim() === "" || v.startsWith("-")) return { argv, error: '--as needs a name, for example `--as "Codex"`, or `--as person`' };
      as = v;
      continue;
    }
    rest.push(a);
  }
  return { argv: rest, as };
}
