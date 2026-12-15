import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  ATTACH_QUESTION,
  type Spot,
  checkServer,
  decideAttach,
  findDeckFolders,
  freeFolder,
  parseDeckRef,
  probeSpot,
  questionError,
  questionInWords,
  shownPath,
} from "./attach";
import { CliError } from "./output";
import * as src from "./source";

const roots: string[] = [];
afterAll(() => {
  for (const r of roots) rmSync(r, { recursive: true, force: true });
});
const tmp = () => {
  const r = mkdtempSync(join(tmpdir(), "lst-attach-"));
  roots.push(r);
  return r;
};
const deckFolder = (dir: string, deck: string, extra: Record<string, unknown> = {}) => {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "talk", liebstoeckel: { deck, ...extra } }));
};

describe("parseDeckRef", () => {
  test("a deck id", () => {
    expect(parseDeckRef("d_7Fz-x")).toEqual({ deckId: "d_7Fz-x" });
    expect(parseDeckRef("  abc  ")).toEqual({ deckId: "abc" });
  });

  test("a workspace link names the deck and the server", () => {
    expect(parseDeckRef("https://app.example.com/decks/abc123/edit")).toEqual({ deckId: "abc123", server: "https://app.example.com" });
    expect(parseDeckRef("https://app.example.com/decks/abc123")).toEqual({ deckId: "abc123", server: "https://app.example.com" });
    expect(parseDeckRef("https://app.example.com/decks/abc123/edit?slide=3#x")).toEqual({ deckId: "abc123", server: "https://app.example.com" });
    expect(parseDeckRef("http://localhost:5173/decks/abc/edit")).toEqual({ deckId: "abc", server: "http://localhost:5173" });
  });

  test("anything else is not a deck", () => {
    expect(parseDeckRef("")).toBeNull();
    expect(parseDeckRef("../talk")).toBeNull();
    expect(parseDeckRef("https://app.example.com/")).toBeNull();
    expect(parseDeckRef("https://app.example.com/folders/abc")).toBeNull();
    expect(parseDeckRef("https://app.example.com/decks/a%2Fb/edit")).toBeNull();
    expect(parseDeckRef("ftp://app.example.com/decks/abc")).toBeNull();
  });
});

describe("checkServer: the sign-in only goes to its own server", () => {
  const creds = { api: "https://app.example.com", token: "t" };

  test("the same origin passes", () => {
    expect(() => checkServer("https://app.example.com", "link", creds)).not.toThrow();
    expect(() => checkServer("https://app.example.com/", "--api", creds)).not.toThrow();
  });

  test("another origin is refused with a login hint for it", () => {
    for (const server of ["https://evil.example", "https://app.example.com:8443", "http://localhost:3000"]) {
      let err: unknown;
      try {
        checkServer(server, "link", creds);
      } catch (e) {
        err = e;
      }
      expect(err).toBeInstanceOf(CliError);
      expect((err as CliError).code).toBe("server_mismatch");
      expect((err as CliError).hint).toBe(`liebstoeckel login --api ${new URL(server).origin}`);
      expect((err as CliError).message).not.toContain("t\"");
    }
  });

  test("plain http is refused outside localhost", () => {
    expect(() => checkServer("http://app.example.com", "link", { api: "http://app.example.com", token: "t" })).toThrow(
      expect.objectContaining({ code: "insecure_server" }),
    );
    expect(() => checkServer("http://localhost:3000", "link", { api: "http://localhost:3000", token: "t" })).not.toThrow();
  });
});

describe("findDeckFolders", () => {
  test("the current folder, a folder above it, or one below it", () => {
    const root = tmp();
    deckFolder(join(root, "repo", "slides"), "d1");
    mkdirSync(join(root, "repo", "slides", "components"), { recursive: true });
    // From the repo's root (a fresh git clone), from the deck, from inside it.
    expect(findDeckFolders("d1", join(root, "repo"), src)).toEqual([join(root, "repo", "slides")]);
    expect(findDeckFolders("d1", join(root, "repo", "slides"), src)).toEqual([join(root, "repo", "slides")]);
    expect(findDeckFolders("d1", join(root, "repo", "slides", "components"), src)).toEqual([join(root, "repo", "slides")]);
    expect(findDeckFolders("d2", join(root, "repo"), src)).toEqual([]);
  });

  test("dependencies and hidden folders are not searched; a sync state names a deck too", () => {
    const root = tmp();
    deckFolder(join(root, "node_modules", "x"), "d1");
    deckFolder(join(root, ".cache", "x"), "d1");
    expect(findDeckFolders("d1", root, src)).toEqual([]);
    src.writeSyncState(join(root, "talk"), { deckId: "d1", api: "https://a", base: null, committed: null });
    expect(findDeckFolders("d1", root, src)).toEqual([join(root, "talk")]);
  });

  test("two folders naming the deck are both found", () => {
    const root = tmp();
    deckFolder(join(root, "a"), "d1");
    deckFolder(join(root, "b"), "d1");
    expect(findDeckFolders("d1", root, src).sort()).toEqual([join(root, "a"), join(root, "b")]);
  });
});

describe("probeSpot", () => {
  test("missing, empty, the deck, another deck, other files, a file", () => {
    const root = tmp();
    mkdirSync(join(root, "empty"));
    deckFolder(join(root, "mine"), "d1");
    deckFolder(join(root, "theirs"), "d9");
    mkdirSync(join(root, "stuff"));
    writeFileSync(join(root, "stuff", "notes.txt"), "x");
    writeFileSync(join(root, "file"), "x");
    expect(probeSpot(join(root, "nope"), "d1", src)).toBe("missing");
    expect(probeSpot(join(root, "empty"), "d1", src)).toBe("empty");
    expect(probeSpot(join(root, "mine"), "d1", src)).toBe("deck");
    expect(probeSpot(join(root, "theirs"), "d1", src)).toBe("other-deck");
    expect(probeSpot(join(root, "stuff"), "d1", src)).toBe("taken");
    expect(probeSpot(join(root, "file"), "d1", src)).toBe("file");
  });
});

describe("decideAttach", () => {
  // Folders built with node:path, so they match what decideAttach resolves on Windows too,
  // where "/work" becomes a drive path such as D:\work.
  const cwd = resolve("/work");
  const at = (...parts: string[]) => resolve(cwd, ...parts);
  const spots = (map: Record<string, Spot>) => (dir: string) => map[dir] ?? "missing";
  const base = { deckId: "d1", title: "Q3 Talk", slug: "q3-talk", cwd, found: [] as string[], spot: spots({}) };

  test("found: one folder names the deck, continue there without asking", () => {
    expect(decideAttach({ ...base, found: [at("repo", "slides")] })).toEqual({ kind: "continue", dir: at("repo", "slides") });
  });

  test("not found: ask where, offering ./<slug> and a path of your own", () => {
    const d = decideAttach(base);
    expect(d.kind).toBe("question");
    if (d.kind !== "question") return;
    expect(d.ask.question).toBe("folder");
    expect(d.ask.text).toContain('"Q3 Talk" (d1)');
    expect(d.ask.choices.map((c) => c.args)).toEqual([["--into", "./q3-talk"], ["--into", "<path>"]]);
  });

  test("not found, and ./<slug> is taken: the next free name is offered", () => {
    const d = decideAttach({ ...base, spot: spots({ [at("q3-talk")]: "taken", [at("q3-talk-2")]: "other-deck" }) });
    expect(d.kind === "question" && d.ask.choices[0]!.args).toEqual(["--into", "./q3-talk-3"]);
  });

  test("several folders name the deck: ask which", () => {
    const d = decideAttach({ ...base, found: [at("a"), at("b")] });
    expect(d.kind === "question" && d.ask.choices.map((c) => c.args)).toEqual([["--dir", "./a"], ["--dir", "./b"]]);
  });

  test("--into a missing or empty folder clones; into the deck's own folder continues", () => {
    expect(decideAttach({ ...base, into: "./talk" })).toEqual({ kind: "clone", dir: at("talk") });
    expect(decideAttach({ ...base, into: resolve("/elsewhere/x"), spot: spots({ [resolve("/elsewhere/x")]: "empty" }) })).toEqual({ kind: "clone", dir: resolve("/elsewhere/x") });
    expect(decideAttach({ ...base, into: "mine", spot: spots({ [at("mine")]: "deck" }) })).toEqual({ kind: "continue", dir: at("mine") });
  });

  test("--into a folder that holds something else: refused with the reason, as a question", () => {
    const d = decideAttach({ ...base, into: "./repo", spot: spots({ [at("repo")]: "taken" }) });
    expect(d.kind).toBe("question");
    if (d.kind !== "question") return;
    expect(d.ask.question).toBe("target_exists");
    expect(d.ask.text).toContain("./repo already holds files that are not this deck");
    expect(d.ask.choices.map((c) => c.args)).toEqual([["--into", "./repo/q3-talk"], ["--into", "<path>"]]);
    const other = decideAttach({ ...base, into: "./old", spot: spots({ [at("old")]: "other-deck" }) });
    expect(other.kind === "question" && other.ask.text).toContain("is linked to another deck");
    expect(other.kind === "question" && other.ask.choices.map((c) => c.id)).toEqual(["path"]);
  });

  test("--dir: the deck continues; another deck is refused; a folder without it asks", () => {
    expect(decideAttach({ ...base, dir: "repo", spot: spots({ [at("repo")]: "deck" }) })).toEqual({ kind: "continue", dir: at("repo") });
    expect(() => decideAttach({ ...base, dir: "repo", spot: spots({ [at("repo")]: "other-deck" }) })).toThrow(expect.objectContaining({ code: "deck_mismatch" }));
    const d = decideAttach({ ...base, dir: "new" });
    expect(d.kind === "question" && d.ask.choices.map((c) => c.args)).toEqual([["--into", "./new"], ["--into", "./q3-talk"], ["--into", "<path>"]]);
  });

  test("--dir and --into together are a usage error", () => {
    expect(() => decideAttach({ ...base, dir: "a", into: "b" })).toThrow(expect.objectContaining({ code: "usage", exit: 2 }));
  });
});

describe("the question for agents and terminals", () => {
  const ask = decideAttach({ deckId: "d1", title: "Talk", slug: "talk", cwd: "/w", found: [], spot: () => "missing" });
  if (ask.kind !== "question") throw new Error("expected a question");

  test("--json: the failure envelope with the question, its choices and exit 2", () => {
    const err = questionError(ask.ask, "d1");
    expect(err.code).toBe(ATTACH_QUESTION);
    expect(err.exit).toBe(2);
    expect(err.message).toBe(ask.ask.text);
    expect(err.hint).toContain("liebstoeckel attach d1 --into ./talk");
    expect(err.details).toEqual({ question: "folder", choices: ask.ask.choices });
  });

  test("in words: every choice with the command that picks it", () => {
    const text = questionInWords(ask.ask, "https://app.example.com/decks/d1/edit");
    expect(text).toContain(ask.ask.text);
    expect(text).toContain("liebstoeckel attach https://app.example.com/decks/d1/edit --into ./talk");
    expect(text).toContain("--into <path>");
  });
});

describe("paths", () => {
  test("shownPath is relative inside the current folder, absolute outside it", () => {
    expect(shownPath("/w", "/w")).toBe(".");
    expect(shownPath("/w", "/w/a/b")).toBe("./a/b");
    expect(shownPath("/w", "/x/y")).toBe("/x/y");
  });

  test("freeFolder skips names that are taken", () => {
    expect(freeFolder("/w", "t", () => "missing")).toBe(join("/w", "t"));
    expect(freeFolder("/w", "t", (d) => (d === join("/w", "t") ? "deck" : "empty"))).toBe(join("/w", "t-2"));
  });
});
