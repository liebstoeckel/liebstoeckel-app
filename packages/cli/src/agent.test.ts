import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { AGENT_MARKERS, agentName, describeAgent, detectAgent, extractAsFlag, GENERIC_MARKERS } from "./agent";

describe("detectAgent", () => {
  test("nothing set is a person", () => {
    expect(detectAgent({})).toEqual({ agent: false });
    expect(detectAgent({ PATH: "/usr/bin", HOME: "/home/x" })).toEqual({ agent: false });
  });

  test("each per-agent marker names its agent", () => {
    const cases: [string, string, string][] = [
      ["CLAUDECODE", "1", "Claude Code"],
      ["CODEX_THREAD_ID", "019a-thread", "Codex"],
      ["CODEX_SESSION_ID", "019a-session", "Codex"],
      ["CODEX_SANDBOX", "seatbelt", "Codex"],
      ["CURSOR_AGENT", "1", "Cursor"],
      ["GEMINI_CLI", "1", "Gemini CLI"],
    ];
    for (const [key, value, name] of cases) {
      expect(detectAgent({ [key]: value })).toEqual({ agent: true, name, via: key });
    }
    // Every listed variable is covered above.
    expect(AGENT_MARKERS.flatMap((m) => m.vars).sort()).toEqual(cases.map(([k]) => k).sort());
  });

  test("a Codex setting people export themselves is not a marker", () => {
    expect(detectAgent({ CODEX_HOME: "/home/x/.codex" })).toEqual({ agent: false });
  });

  test("an empty or falsy per-agent value does not count", () => {
    expect(detectAgent({ CLAUDECODE: "" })).toEqual({ agent: false });
    expect(detectAgent({ CLAUDECODE: "0" })).toEqual({ agent: false });
  });

  test("per-agent markers win over the generic ones", () => {
    expect(detectAgent({ CLAUDECODE: "1", AI_AGENT: "something-else" })).toEqual({ agent: true, name: "Claude Code", via: "CLAUDECODE" });
    expect(detectAgent({ GEMINI_CLI: "1", AGENT: "amp" })).toEqual({ agent: true, name: "Gemini CLI", via: "GEMINI_CLI" });
  });

  test("a generic marker with a known slug gives the agent's name", () => {
    expect(detectAgent({ AI_AGENT: "claude-code_2-1-337_agent" })).toEqual({ agent: true, name: "Claude Code", via: "AI_AGENT" });
    expect(detectAgent({ AI_AGENT: "github_copilot_vscode_agent" })).toEqual({ agent: true, name: "GitHub Copilot", via: "AI_AGENT" });
    expect(detectAgent({ AI_AGENT: "opencode" })).toEqual({ agent: true, name: "OpenCode", via: "AI_AGENT" });
    expect(detectAgent({ AGENT: "amp" })).toEqual({ agent: true, name: "Amp", via: "AGENT" });
  });

  test("a generic marker with an unknown name shows that name", () => {
    expect(detectAgent({ AI_AGENT: "my-bot" })).toEqual({ agent: true, name: "my-bot", via: "AI_AGENT" });
    expect(detectAgent({ AGENT: "Deck Helper" })).toEqual({ agent: true, name: "Deck Helper", via: "AGENT" });
  });

  test("a bare truthy generic marker is an unnamed agent", () => {
    for (const v of ["1", "true", "yes", "on", "TRUE"]) {
      expect(detectAgent({ AGENT: v })).toEqual({ agent: true, name: "Agent", via: "AGENT" });
    }
  });

  test("AI_AGENT is read before AGENT", () => {
    expect(detectAgent({ AI_AGENT: "codex", AGENT: "amp" })).toEqual({ agent: true, name: "Codex", via: "AI_AGENT" });
  });

  test("a falsy generic value opts out, even over a per-agent marker", () => {
    for (const v of ["0", "false", "no", "off", "False"]) {
      expect(detectAgent({ AI_AGENT: v })).toEqual({ agent: false, via: "AI_AGENT" });
      expect(detectAgent({ AGENT: v, CLAUDECODE: "1" })).toEqual({ agent: false, via: "AGENT" });
    }
  });

  test("LIEBSTOECKEL_AGENT names the agent over the detection", () => {
    expect(detectAgent({ LIEBSTOECKEL_AGENT: "Codex" })).toEqual({ agent: true, name: "Codex", via: "LIEBSTOECKEL_AGENT" });
    expect(detectAgent({ LIEBSTOECKEL_AGENT: "Aider", CLAUDECODE: "1" })).toEqual({ agent: true, name: "Aider", via: "LIEBSTOECKEL_AGENT" });
  });

  test("--as names the agent over LIEBSTOECKEL_AGENT and the detection", () => {
    expect(detectAgent({}, { as: "Codex" })).toEqual({ agent: true, name: "Codex", via: "--as" });
    expect(detectAgent({ LIEBSTOECKEL_AGENT: "Aider", CLAUDECODE: "1" }, { as: "Codex" })).toEqual({ agent: true, name: "Codex", via: "--as" });
  });

  test("person forces a person, from --as or LIEBSTOECKEL_AGENT", () => {
    expect(detectAgent({ CLAUDECODE: "1" }, { as: "person" })).toEqual({ agent: false, via: "--as" });
    expect(detectAgent({ CLAUDECODE: "1", LIEBSTOECKEL_AGENT: "Person" })).toEqual({ agent: false, via: "LIEBSTOECKEL_AGENT" });
    // --as beats the env var either way.
    expect(detectAgent({ LIEBSTOECKEL_AGENT: "person" }, { as: "Codex" })).toEqual({ agent: true, name: "Codex", via: "--as" });
  });

  test("an empty override is ignored", () => {
    expect(detectAgent({ LIEBSTOECKEL_AGENT: " ", CLAUDECODE: "1" }, { as: "" })).toEqual({ agent: true, name: "Claude Code", via: "CLAUDECODE" });
  });

  test("the generic markers are AI_AGENT, then AGENT", () => {
    expect([...GENERIC_MARKERS]).toEqual(["AI_AGENT", "AGENT"]);
  });
});

describe("agentName", () => {
  test("strips what does not belong in a name and caps the length", () => {
    expect(agentName("bot<script>")).toBe("botscript");
    expect(agentName("x".repeat(100))).toHaveLength(64);
    expect(agentName("$$$")).toBe("Agent");
  });

  test("a slug matches only as a whole word", () => {
    expect(agentName("pi")).toBe("pi");
    expect(agentName("pipeline-bot")).toBe("pipeline-bot");
    expect(agentName("codex@1.2")).toBe("Codex");
  });
});

describe("describeAgent", () => {
  test("says who and how", () => {
    expect(describeAgent({ agent: true, name: "Claude Code", via: "CLAUDECODE" })).toContain("run by Claude Code (detected from CLAUDECODE");
    expect(describeAgent({ agent: true, name: "Codex", via: "--as" })).toContain("named by --as");
    expect(describeAgent({ agent: false })).toContain("run by a person (no agent marker");
    expect(describeAgent({ agent: false, via: "--as" })).toBe("run by a person (set by --as)");
    expect(describeAgent({ agent: false, via: "AI_AGENT" })).toBe("run by a person (AI_AGENT opts out)");
  });
});

describe("extractAsFlag", () => {
  test("takes --as <name> and --as=<name> out, anywhere before --", () => {
    expect(extractAsFlag(["doctor", "--as", "Codex", "--json"])).toEqual({ argv: ["doctor", "--json"], as: "Codex" });
    expect(extractAsFlag(["--as=person", "dev", "--live"])).toEqual({ argv: ["dev", "--live"], as: "person" });
    expect(extractAsFlag(["build", "--", "--as", "x"])).toEqual({ argv: ["build", "--", "--as", "x"], as: undefined });
  });

  test("the last --as wins", () => {
    expect(extractAsFlag(["--as", "A", "doctor", "--as", "B"]).as).toBe("B");
  });

  test("no --as leaves argv alone", () => {
    expect(extractAsFlag(["doctor", "--json"])).toEqual({ argv: ["doctor", "--json"], as: undefined });
  });

  test("a missing value is an error", () => {
    expect(extractAsFlag(["doctor", "--as"]).error).toContain("--as needs a name");
    expect(extractAsFlag(["doctor", "--as", "--json"]).error).toContain("--as needs a name");
    expect(extractAsFlag(["doctor", "--as="]).error).toContain("--as needs a name");
  });
});

// ── through the CLI ─────────────────────────────────────────────────────────

const CLI = join(import.meta.dir, "cli.ts");
const MARKERS = new Set([...AGENT_MARKERS.flatMap((m) => m.vars), ...GENERIC_MARKERS]);

/** `liebstoeckel doctor --json` with a clean environment plus `extra`: no agent
 *  marker of the session running the tests leaks in. */
async function doctorJson(args: string[], extra: Record<string, string> = {}) {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined && !k.startsWith("LIEBSTOECKEL_") && !MARKERS.has(k)) env[k] = v;
  }
  const proc = Bun.spawn([process.execPath, CLI, ...args], {
    env: { ...env, LIEBSTOECKEL_NO_UPDATE_CHECK: "1", LIEBSTOECKEL_CHROMIUM: "/nonexistent/chromium", ...extra },
    stdout: "pipe",
    stderr: "pipe",
    stdin: "ignore",
  });
  const [stdout, stderr, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  return { code, stdout, stderr, doc: stdout.trim() ? JSON.parse(stdout) : undefined };
}

describe("doctor --json shows who runs the CLI", () => {
  const T = 30_000;

  test("CLAUDECODE=1 reports Claude Code", async () => {
    const r = await doctorJson(["doctor", "--json"], { CLAUDECODE: "1" });
    expect(r.doc.agent).toEqual({ agent: true, name: "Claude Code", via: "CLAUDECODE" });
  }, T);

  test("nothing set reports a person", async () => {
    const r = await doctorJson(["doctor", "--json"]);
    expect(r.doc.agent).toEqual({ agent: false });
  }, T);

  test("--as names the agent, in any position", async () => {
    expect((await doctorJson(["--as", "Codex", "doctor", "--json"])).doc.agent).toEqual({ agent: true, name: "Codex", via: "--as" });
    expect((await doctorJson(["doctor", "--json", "--as=Codex"], { CLAUDECODE: "1" })).doc.agent).toEqual({ agent: true, name: "Codex", via: "--as" });
  }, T);

  test("--as person and LIEBSTOECKEL_AGENT=person force a person", async () => {
    expect((await doctorJson(["doctor", "--json", "--as", "person"], { CLAUDECODE: "1" })).doc.agent).toEqual({ agent: false, via: "--as" });
    expect((await doctorJson(["doctor", "--json"], { CLAUDECODE: "1", LIEBSTOECKEL_AGENT: "person" })).doc.agent).toEqual({
      agent: false,
      via: "LIEBSTOECKEL_AGENT",
    });
  }, T);

  test("LIEBSTOECKEL_AGENT names the agent", async () => {
    expect((await doctorJson(["doctor", "--json"], { LIEBSTOECKEL_AGENT: "Codex" })).doc.agent).toEqual({
      agent: true,
      name: "Codex",
      via: "LIEBSTOECKEL_AGENT",
    });
  }, T);

  test("--as without a name is a usage error", async () => {
    const r = await doctorJson(["doctor", "--json", "--as"]);
    expect(r.code).toBe(2);
    expect(r.doc).toMatchObject({ ok: false, code: "usage" });
  }, T);

  test("the prose report says who runs it", async () => {
    const r = await doctorJson(["doctor", "--no-json"], { CLAUDECODE: "1" });
    expect(r.stderr).toContain("run by Claude Code (detected from CLAUDECODE");
  }, T);
});
