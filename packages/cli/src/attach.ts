// `liebstoeckel attach <deck>`: from a cloud deck to a local folder that mirrors it,
// in one command. It continues in a folder that already names the deck, or clones
// the deck into a new one, and then runs `dev --live` there. It never guesses: an
// open question (where to clone, which of several folders, a target that holds
// something else) is asked in the terminal, or returned to an agent as one JSON
// document naming the flags that answer it.
import { defineCommand } from "citty";
import { existsSync, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { CLOUD_ARGS, JSON_ARG, notLoggedIn, resolveOrg, runLogin, slugifyKey } from "./cloud";
import { type Creds, loadCreds } from "./creds";
import { CliError, bodyExcerpt, fail, reporting, termsFailure, usageError, wantsJson, withLogToStderr } from "./output";
import type { SyncAccess } from "./source";

// ---- the deck named on the command line (pure) --------------------------------------

export interface DeckRef {
  deckId: string;
  /** The server's origin, when the deck was named by a workspace link. */
  server?: string;
}

const DECK_ID = /^[\w-]{1,200}$/;

/** A deck id, or a workspace link (`https://<app>/decks/<id>/edit`) that also names
 *  the server. Null for anything else. */
export function parseDeckRef(raw: string): DeckRef | null {
  const text = raw.trim();
  if (DECK_ID.test(text)) return { deckId: text };
  if (!/^https?:\/\//i.test(text)) return null;
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return null;
  }
  const match = /^\/decks\/([^/]+)(?:\/[^/]*)*\/?$/.exec(url.pathname);
  const id = match ? decodeURIComponent(match[1]!) : "";
  return DECK_ID.test(id) ? { deckId: id, server: url.origin } : null;
}

// ---- the folders that name a deck -------------------------------------------------

/** The deck a folder names: its package.json field, else this machine's sync state.
 *  Null when it names none or the field cannot be read (the command run in that
 *  folder says why). */
export function folderDeck(dir: string, src: typeof import("./source")): string | null {
  try {
    return src.readDeckField(dir)?.deck ?? src.readSyncState(dir)?.deckId ?? null;
  } catch {
    return null;
  }
}

const SKIP_DIRS = new Set(["node_modules", "dist", "build", "out", "coverage", "vendor"]);

/**
 * Folders that name `deckId`: `start` and the folders above it (nearest first, never
 * above the home folder), then the folders below it, at most `depth` levels down,
 * leaving out dependencies, build output and hidden folders. A fresh clone of a repo
 * holding the deck in a subfolder is found from the repo's root.
 */
export function findDeckFolders(deckId: string, start: string, src: typeof import("./source"), depth = 3): string[] {
  const found: string[] = [];
  const home = resolve(homedir());
  for (let at = resolve(start); ; at = dirname(at)) {
    if (folderDeck(at, src) === deckId) {
      found.push(at);
      break;
    }
    if (at === home || dirname(at) === at) break;
  }
  let visited = 0;
  const walk = (dir: string, level: number) => {
    if (level > depth || visited > 5000) return;
    let entries: import("node:fs").Dirent[];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (!e.isDirectory() || e.name.startsWith(".") || SKIP_DIRS.has(e.name)) continue;
      visited++;
      const sub = join(dir, e.name);
      if (folderDeck(sub, src) === deckId) found.push(sub);
      else walk(sub, level + 1);
    }
  };
  walk(resolve(start), 1);
  return [...new Set(found)];
}

/** What is at a path a clone would write into. */
export type Spot = "missing" | "empty" | "deck" | "other-deck" | "taken" | "file";

export function probeSpot(dir: string, deckId: string, src: typeof import("./source")): Spot {
  if (!existsSync(dir)) return "missing";
  try {
    if (!statSync(dir).isDirectory()) return "file";
  } catch {
    return "file";
  }
  const named = folderDeck(dir, src);
  if (named === deckId) return "deck";
  if (named) return "other-deck";
  try {
    return readdirSync(dir).length === 0 ? "empty" : "taken";
  } catch {
    return "taken";
  }
}

// ---- the decision (pure) -----------------------------------------------------------------

export interface Choice {
  id: string;
  label: string;
  /** The flags that answer the question with this choice. `<path>` stands for a folder of your choosing. */
  args: string[];
}

export interface Question {
  question: "folder" | "target_exists";
  /** The question in words. */
  text: string;
  choices: Choice[];
}

export type Decision = { kind: "continue"; dir: string } | { kind: "clone"; dir: string } | { kind: "question"; ask: Question };

export interface DecideInput {
  deckId: string;
  title: string;
  slug: string;
  cwd: string;
  /** `--dir`: the folder that should hold the deck. */
  dir?: string;
  /** `--into`: where to clone. */
  into?: string;
  /** Folders found naming the deck (when neither flag is given). */
  found: string[];
  /** What is at a path (see `probeSpot`). */
  spot: (dir: string) => Spot;
}

/** How a path reads in a suggested command: relative to the current folder when it is inside it. */
export function shownPath(cwd: string, dir: string): string {
  const rel = relative(cwd, dir);
  if (!rel) return ".";
  if (rel.startsWith("..") || isAbsolute(rel)) return dir;
  return `./${rel.split(sep).join("/")}`;
}

/** A free folder for a clone: `<parent>/<slug>`, else `<slug>-2`, `<slug>-3`, ... */
export function freeFolder(parent: string, slug: string, spot: (dir: string) => Spot): string {
  for (let n = 1; n < 100; n++) {
    const dir = join(parent, n === 1 ? slug : `${slug}-${n}`);
    const s = spot(dir);
    if (s === "missing" || s === "empty") return dir;
  }
  return join(parent, `${slug}-${Date.now().toString(36)}`);
}

const pathChoice: Choice = { id: "path", label: "clone into another folder of your choosing, for example one inside your repo", args: ["--into", "<path>"] };

/** Where the deck goes: a folder that has it, a new folder, or a question to ask. */
export function decideAttach(o: DecideInput): Decision {
  const named = `"${o.title}" (${o.deckId})`;
  if (o.dir && o.into) throw usageError("use either --dir (a folder that has the deck) or --into (where to clone it), not both");
  if (o.dir) {
    const dir = resolve(o.cwd, o.dir);
    const spot = o.spot(dir);
    if (spot === "deck") return { kind: "continue", dir };
    if (spot === "other-deck") {
      throw new CliError(`${shownPath(o.cwd, dir)} is linked to another deck, not ${named}`, {
        code: "deck_mismatch",
        hint: `clone ${o.deckId} somewhere else with --into <path>, or run attach without --dir`,
      });
    }
    const here = freeFolder(o.cwd, o.slug, o.spot);
    return {
      kind: "question",
      ask: {
        question: "folder",
        text: `${shownPath(o.cwd, dir)} is not linked to the deck ${named}. Where should it be cloned?`,
        choices: [
          ...(spot === "missing" || spot === "empty" ? [{ id: "dir", label: `clone into ${shownPath(o.cwd, dir)}`, args: ["--into", shownPath(o.cwd, dir)] }] : []),
          { id: "clone", label: `clone into ${shownPath(o.cwd, here)}`, args: ["--into", shownPath(o.cwd, here)] },
          pathChoice,
        ],
      },
    };
  }
  if (o.into) {
    const dir = resolve(o.cwd, o.into);
    const spot = o.spot(dir);
    if (spot === "missing" || spot === "empty") return { kind: "clone", dir };
    if (spot === "deck") return { kind: "continue", dir };
    const inside = freeFolder(dir, o.slug, o.spot);
    const why = spot === "other-deck" ? "is linked to another deck" : spot === "file" ? "is a file" : "already holds files that are not this deck";
    return {
      kind: "question",
      ask: {
        question: "target_exists",
        text: `${shownPath(o.cwd, dir)} ${why}, so the deck ${named} is not cloned there. Where should it go instead?`,
        choices: [
          ...(spot === "taken" ? [{ id: "inside", label: `clone into ${shownPath(o.cwd, inside)}, a new folder inside it`, args: ["--into", shownPath(o.cwd, inside)] }] : []),
          pathChoice,
        ],
      },
    };
  }
  if (o.found.length === 1) return { kind: "continue", dir: o.found[0]! };
  if (o.found.length > 1) {
    return {
      kind: "question",
      ask: {
        question: "folder",
        text: `${o.found.length} folders here are linked to the deck ${named}. Which one should it continue in?`,
        choices: o.found.map((dir, i) => ({ id: `folder-${i + 1}`, label: `continue in ${shownPath(o.cwd, dir)}`, args: ["--dir", shownPath(o.cwd, dir)] })),
      },
    };
  }
  const here = freeFolder(o.cwd, o.slug, o.spot);
  return {
    kind: "question",
    ask: {
      question: "folder",
      text: `No folder here is linked to the deck ${named}. Where should it be cloned?`,
      choices: [{ id: "clone", label: `clone into ${shownPath(o.cwd, here)}`, args: ["--into", shownPath(o.cwd, here)] }, pathChoice],
    },
  };
}

/** The stable code of an open question, for agents to branch on. */
export const ATTACH_QUESTION = "attach_question";

/** The open question as the CLI's failure document: exit 2, the question in words,
 *  and the choices with the flags that answer each. */
export function questionError(ask: Question, ref: string): CliError {
  const first = ask.choices[0]!;
  return new CliError(ask.text, {
    code: ATTACH_QUESTION,
    exit: 2,
    hint: `run it again with your answer, for example \`liebstoeckel attach ${ref} ${first.args.join(" ")}\``,
    details: { question: ask.question, choices: ask.choices },
  });
}

/** The question in words for a terminal that cannot answer it: the text and each choice with its flags. */
export function questionInWords(ask: Question, ref: string): string {
  const lines = ask.choices.map((c) => `  - ${c.label}: liebstoeckel attach ${ref} ${c.args.join(" ")}`);
  return `${ask.text}\n${lines.join("\n")}`;
}

// ---- which server, and the sign-in ------------------------------------------------------

/**
 * The stored sign-in for the deck's server, checked before anything signed is sent:
 * the token only ever goes to the server it was made for. A server named by the link
 * (or `--api`, or the folder's package.json) on another origin is refused with
 * `server_mismatch`, one that is not https (outside localhost) with `insecure_server`.
 */
export function checkServer(server: string, from: "link" | "--api", creds: Creds, src: typeof import("./source")): void {
  const origin = src.serverOrigin(server);
  const what = from === "link" ? "the link names the server" : "--api names the server";
  if (!origin) {
    throw new CliError(`${what} ${server}, which is not https; the sign-in is only sent over https (or to localhost)`, {
      code: "insecure_server",
      details: { server },
    });
  }
  let signedIn: string | null = null;
  try {
    signedIn = new URL(creds.api).origin;
  } catch {
    // no usable sign-in: a mismatch like any other
  }
  if (origin !== signedIn) {
    throw new CliError(`the deck is on ${origin}, but you are signed in to ${signedIn ?? creds.api}; your sign-in is never sent to another server`, {
      code: "server_mismatch",
      hint: `liebstoeckel login --api ${origin}`,
      details: { server: origin, signedIn: signedIn ?? creds.api },
    });
  }
}

// ---- talking to the control plane -----------------------------------------------------

interface CloudDeck {
  id: string;
  title: string;
  deckKey?: string | null;
  source?: string | null;
}

interface Cloud {
  api: string;
  token: string;
  org?: string;
}

const headersFor = (cloud: Cloud): Record<string, string> => ({
  authorization: `Bearer ${cloud.token}`,
  ...(cloud.org ? { "x-org-slug": cloud.org } : {}),
});

async function fetchDeck(cloud: Cloud, deckId: string): Promise<CloudDeck> {
  const res = await fetch(`${cloud.api}/api/v1/decks/${encodeURIComponent(deckId)}`, { headers: headersFor(cloud) });
  if (res.ok) return ((await res.json()) as { deck: CloudDeck }).deck;
  const terms = await termsFailure(res);
  if (terms) throw terms;
  if (res.status === 401) throw new CliError("session expired", { code: "session_expired", hint: "run `liebstoeckel login` again" });
  if (res.status === 404) throw new DeckMissing();
  if (res.status === 403) throw new CliError(`you are not a member of the workspace ${cloud.org}`, { code: "forbidden", hint: "`liebstoeckel orgs` lists yours" });
  throw new CliError(`could not read the deck: ${res.status} ${await bodyExcerpt(res)}`.trim(), { code: "request_failed" });
}

class DeckMissing extends Error {}

/** The deck and the workspace it is in. With the workspace fixed (`pinned`: --org,
 *  or the folder's sync state) only that one is asked; otherwise a miss in the
 *  default one searches the user's other workspaces, since deck ids are unique. */
async function locateDeck(cloud: Cloud, deckId: string, pinned: boolean, src: typeof import("./source")): Promise<{ cloud: Cloud; deck: CloudDeck }> {
  try {
    return { cloud, deck: await fetchDeck(cloud, deckId) };
  } catch (err) {
    if (!(err instanceof DeckMissing)) throw err;
  }
  const org = pinned ? null : await src.findDeckOrg(cloud, deckId, cloud.org);
  if (!org) throw src.deckNotFound(deckId, pinned ? (cloud.org ?? null) : null);
  const found = { ...cloud, org };
  try {
    return { cloud: found, deck: await fetchDeck(found, deckId) };
  } catch (err) {
    throw err instanceof DeckMissing ? src.deckNotFound(deckId, org) : err;
  }
}

/**
 * Live-source access to the deck: GET first, which never changes anything. Only when
 * the deck has no live source yet is it turned on (POST), which the server allows to
 * people who may manage the deck; anyone else is told who can.
 */
async function deckAccess(cloud: Cloud, deck: CloudDeck, src: typeof import("./source")): Promise<{ access: SyncAccess; enabled: boolean }> {
  try {
    return { access: await src.sourceAccess(cloud, deck.id, false), enabled: false };
  } catch (err) {
    if (!(err instanceof src.SyncError) || err.status !== 404 || deck.source === "sync") throw explainAccess(err, src);
  }
  try {
    return { access: await src.sourceAccess(cloud, deck.id, true), enabled: true };
  } catch (err) {
    if (err instanceof src.SyncError && err.status === 403) {
      throw new CliError(`the deck ${deck.id} has no live source yet, and only someone who may manage it can turn it on`, {
        code: "no_live_source",
        hint: "ask its owner to open it in the workspace, or to run `liebstoeckel push --source` from the folder that has its files",
      });
    }
    throw explainAccess(err, src);
  }
}

function explainAccess(err: unknown, src: typeof import("./source")): unknown {
  if (err instanceof src.SyncError && err.status === 401) return new CliError("session expired", { code: "session_expired", hint: "run `liebstoeckel login` again" });
  if (err instanceof src.SyncError && err.status === 503) return new CliError(err.message, { code: "sync_unavailable" });
  return err;
}

// ---- asking in the terminal ---------------------------------------------------------------

/** Ask the question in the terminal; returns the flags of the answer. */
async function askInTerminal(ask: Question): Promise<string[]> {
  const { createInterface } = await import("node:readline/promises");
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    console.log(`\n${ask.text}\n`);
    ask.choices.forEach((c, i) => console.log(`  ${i + 1}) ${c.label}`));
    for (;;) {
      const answer = (await rl.question(`\nchoose 1-${ask.choices.length} [1]: `)).trim() || "1";
      const choice = ask.choices[Number(answer) - 1];
      if (!choice) continue;
      if (!choice.args.includes("<path>")) return choice.args;
      const path = (await rl.question("folder: ")).trim();
      if (path) return choice.args.map((a) => (a === "<path>" ? path : a));
    }
  } finally {
    rl.close();
  }
}

// ---- the command ------------------------------------------------------------------------------

export interface AttachResult {
  ok: true;
  deck: { id: string; title: string };
  dir: string;
  action: "cloned" | "continued";
  /** The live source: edit or read access, and whether attach turned it on. */
  source: { role: "edit" | "read"; enabled: boolean; readOnly?: string };
  /** Files written into the folder (the clone, or the cloud's edits pulled in). */
  written: string[];
  /** The deck id in the folder's package.json. */
  packageJson: string | null;
  /** The deck's dependencies were installed (the folder had no node_modules). */
  installed: boolean;
}

interface AttachArgs {
  deck?: string;
  dir?: string;
  into?: string;
  port?: string;
  org?: string;
  api?: string;
  json?: boolean;
}

export const attachCommand = defineCommand({
  meta: {
    name: "attach",
    description: "work on a cloud deck in a local folder: continue in the folder that has it, or clone it, then run `dev --live`, coming soon",
  },
  args: {
    deck: { type: "positional", required: false, description: "deck id, or the workspace link (https://<app>/decks/<id>/edit)", valueHint: "deck" },
    dir: { type: "string", description: "the folder that has the deck (default: found from here)", valueHint: "folder" },
    into: { type: "string", description: "clone into this folder (missing or empty)", valueHint: "path" },
    port: { type: "string", description: "port for the dev server (default: 3000)", valueHint: "port" },
    org: CLOUD_ARGS.org,
    api: CLOUD_ARGS.api,
    json: JSON_ARG,
  },
  async run({ args }) {
    const json = wantsJson(args.json);
    const interactive = !json && !!process.stdin.isTTY && !!process.stdout.isTTY;
    let dir = "";
    await reporting(json, async () => {
      dir = await withLogToStderr(json, () => runAttach(args, json, interactive));
    });
    // Like `liebstoeckel dev --live --dir <folder>`, in this process. Not through the
    // umbrella's command map: importing cli.ts from a running command waits on its
    // top-level await, which is this very run.
    const { runCommand } = await import("citty");
    const rawArgs = ["--dir", dir, "--live", ...(args.port ? ["--port", args.port] : []), ...(json ? ["--json"] : [])];
    try {
      const { devCommand } = await import("@liebstoeckel/dev-server/cli");
      await runCommand(devCommand, { rawArgs });
    } catch (err) {
      fail(json, new CliError(`the folder is ready, but \`liebstoeckel dev --live\` could not start: ${err instanceof Error ? err.message : String(err)}`, {
        code: "dev_failed",
        hint: `liebstoeckel dev --live --dir ${dir}`,
      }));
    }
  },
});

/** Everything before `dev --live`: the deck, the folder, the files. Returns the folder. */
async function runAttach(args: AttachArgs, json: boolean, interactive: boolean): Promise<string> {
  const src = await import("./source");
  if (!args.deck) throw usageError("no deck given: liebstoeckel attach <deck id or workspace link>");
  const ref = parseDeckRef(args.deck);
  if (!ref) throw usageError(`${args.deck} is not a deck id or a workspace link`, "copy the command from the deck's Work locally panel, or pass https://<app>/decks/<id>/edit");
  const cwd = process.cwd();
  const shownRef = args.deck.trim();

  // Nothing over the network yet: which folders name the deck.
  const found = args.dir || args.into ? [] : findDeckFolders(ref.deckId, cwd, src);

  // The sign-in, and the server it is for.
  let creds = await loadCreds();
  const fieldServer = found.length === 1 ? (src.readDeckField(found[0]!)?.server ?? null) : null;
  const server = ref.server ?? args.api?.replace(/\/+$/, "") ?? fieldServer ?? creds?.api ?? process.env.LIEBSTOECKEL_API?.replace(/\/+$/, "");
  if (!creds) {
    // Signing in opens a page for a person; an agent's run reports it and changes nothing.
    if (!interactive || !server) {
      throw new CliError("not logged in", {
        code: "not_logged_in",
        hint: server ? `sign in first: liebstoeckel login --api ${src.serverOrigin(server) ?? server}` : "liebstoeckel cloud is coming soon; run `liebstoeckel login --api <https://app-host>` once a control plane is available",
      });
    }
    const origin = src.serverOrigin(server);
    if (!origin) {
      throw new CliError(`${server} is not https; the sign-in is only sent over https (or to localhost)`, { code: "insecure_server", details: { server } });
    }
    await runLogin(origin);
    creds = await loadCreds();
    if (!creds) notLoggedIn();
  }
  if (ref.server) checkServer(ref.server, "link", creds, src);
  if (args.api) checkServer(args.api, "--api", creds, src);
  if (fieldServer && !ref.server && !args.api) src.checkFieldServer(fieldServer, creds.api);
  const api = creds.api.replace(/\/+$/, "");
  const foundState = found.length === 1 ? src.readSyncState(found[0]!) : null;
  const org = resolveOrg(args, foundState?.org ?? creds.org);
  // The deck (a read: nothing changes on a question round), in the workspace --org
  // or the folder's sync state names, else found by its id among the user's.
  const { cloud, deck } = await locateDeck({ api, token: creds.token, ...(org ? { org } : {}) }, ref.deckId, !!(args.org || foundState?.org), src);
  const slug = slugifyKey(deck.title || "") || slugifyKey(deck.deckKey ?? "") || "deck";
  let decision = decideAttach({ deckId: ref.deckId, title: deck.title, slug, cwd, dir: args.dir, into: args.into, found, spot: (d) => probeSpot(d, ref.deckId, src) });
  while (decision.kind === "question") {
    if (json) throw questionError(decision.ask, shownRef);
    if (!interactive) throw new CliError(questionInWords(decision.ask, shownRef), { code: ATTACH_QUESTION, exit: 2 });
    const answer = await askInTerminal(decision.ask);
    const flag = answer[0] === "--dir" ? { dir: answer[1], into: undefined } : { dir: undefined, into: answer[1] };
    decision = decideAttach({ deckId: ref.deckId, title: deck.title, slug, cwd, ...flag, found: [], spot: (d) => probeSpot(d, ref.deckId, src) });
  }

  // Answered: from here on things change (the live source, the folder).
  const { access, enabled } = await deckAccess(cloud, deck, src);
  const say = json ? console.error : console.log;
  let written: string[];
  let packageJson: string | null;
  if (decision.kind === "clone") {
    say(`cloning "${deck.title}" into ${shownPath(cwd, decision.dir)}`);
    const cloned = await src.cloneDeck(decision.dir, access, { deckId: deck.id, api, ...(cloud.org ? { org: cloud.org } : {}) });
    written = [...cloned.files, ...cloned.images].sort();
    packageJson = cloned.packageJson;
  } else {
    const link = src.resolveDeckLink(decision.dir);
    if (!link || link.deckId !== deck.id) throw new CliError(`${shownPath(cwd, decision.dir)} is not linked to the deck ${deck.id}`, { code: "deck_mismatch" });
    if (link.field?.server && !args.api && !ref.server) src.checkFieldServer(link.field.server, creds.api);
    say(`continuing in ${shownPath(cwd, decision.dir)}`);
    packageJson = src.addMissingDeckField(decision.dir, link, cloud, access.role);
    const pulled = await src.pullDeck(decision.dir, src.linkedState(link, cloud), access);
    if (pulled.kind === "conflict") {
      throw new CliError(`your files and the live deck conflict in ${pulled.conflicts.map((c) => c.path).join(", ")}`, {
        code: "conflict",
        hint: `resolve the conflict markers, then run \`liebstoeckel attach ${shownRef}\` again`,
        details: { conflicts: pulled.conflicts.map((c) => ({ path: c.path, kind: c.kind })) },
      });
    }
    written = [...pulled.written, ...(pulled.images?.written ?? [])].sort();
  }

  // A deck's dependencies, as `liebstoeckel install` does it: no lifecycle scripts.
  let installed = false;
  if (existsSync(join(decision.dir, "package.json")) && !existsSync(join(decision.dir, "node_modules"))) {
    say("installing the deck's dependencies (liebstoeckel install)");
    const { runInstall } = await import("./install");
    if (!(await runInstall(decision.dir))) {
      throw new CliError("the deck's files are in place, but its dependencies did not install (see above)", {
        code: "install_failed",
        hint: `liebstoeckel install --dir ${shownPath(cwd, decision.dir)}, then liebstoeckel dev --live --dir ${shownPath(cwd, decision.dir)}`,
      });
    }
    installed = true;
  }

  const readOnly = access.role === "read" ? (access.readOnly?.error ?? "you may view this deck, but editing it needs edit rights") : undefined;
  const result: AttachResult = {
    ok: true,
    deck: { id: deck.id, title: deck.title },
    dir: decision.dir,
    action: decision.kind === "clone" ? "cloned" : "continued",
    source: { role: access.role, enabled, ...(readOnly ? { readOnly } : {}) },
    written,
    packageJson,
    installed,
  };
  if (json) {
    // One line before dev's own output, which follows on the next lines.
    process.stdout.write(`${JSON.stringify(result)}\n`);
  } else {
    const verb = result.action === "cloned" ? `cloned (${written.length} files)` : written.length ? `caught up (${written.length} files updated)` : "already up to date";
    console.log(`✓ "${deck.title}" ${verb} in ${shownPath(cwd, decision.dir)}`);
    if (packageJson === "written") console.log(`  package.json now names the deck (${deck.id}); commit it to link every clone of this folder`);
    if (enabled) console.log("  live source editing is now on for this deck");
    if (readOnly) console.log(`  read-only: ${readOnly}. The preview runs; your edits stay in this folder.`);
    console.log("  starting liebstoeckel dev --live\n");
  }
  return decision.dir;
}
