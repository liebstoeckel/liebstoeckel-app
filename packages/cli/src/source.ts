// Live source sync for a local deck folder: the sync state file, catching up
// with the live document (`pull`), uploading local work (`push --source`),
// and committing others' edits with their names (`sync commit`). Shared by the
// cloud commands and `liebstoeckel dev --live`.

import { existsSync, lstatSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { createHash } from "node:crypto";
import {
  type CheckpointRecord,
  type FileConflict,
  type FileTree,
  IMAGE_HASH,
  MAX_SOURCE_BYTES,
  findCheckpoint,
  isImagePath,
  isSyncPath,
  mergeTrees,
  publicFindings,
  scanTree,
  withProtocol,
} from "@liebstoeckel/dev-server/sync";
import { type SourceListing, listDeckSources } from "@liebstoeckel/dev-server/source-files";
import { loadCreds, resolveOrg } from "./creds";
import { CliError, termsFailure } from "./output";

// ---- sync state -------------------------------------------------------------

export interface SyncState {
  deckId: string;
  api: string;
  org?: string;
  /** The checkpoint the local files were last in sync with: the merge base. */
  base: string | null;
  /** The checkpoint whose authors were last credited by `sync commit`. */
  committed: string | null;
  /** Set when `pull` left conflict markers: the checkpoint they merged in. */
  pending?: string | null;
  /** A picture of this folder the cloud deck stores encoded again (it carried camera
   *  data or was over the size caps): the folder's file hash -> the deck's. So the
   *  folder's own file counts as that picture, and is never uploaded twice. */
  promoted?: Record<string, string>;
}

export const syncStatePath = (deckDir: string) => join(deckDir, ".liebstoeckel", "sync.json");

export function readSyncState(deckDir: string): SyncState | null {
  try {
    return JSON.parse(readFileSync(syncStatePath(deckDir), "utf8")) as SyncState;
  } catch {
    return null;
  }
}

export function writeSyncState(deckDir: string, state: SyncState): void {
  const path = syncStatePath(deckDir);
  mkdirSync(dirname(path), { recursive: true });
  // The whole folder is local dev state; keep it out of the developer's repo.
  const ignore = join(dirname(path), ".gitignore");
  if (!existsSync(ignore)) writeFileSync(ignore, "*\n");
  writeFileSync(path, `${JSON.stringify(state, null, 2)}\n`);
}

// ---- the deck id in package.json ----------------------------------------------------

/** The control plane a deck folder talks to when its package.json names none. There
 *  is no hosted default yet, so every linked folder records its server. */
export const DEFAULT_API: string | null = null;

/** What a deck folder's package.json says about its cloud deck:
 *  `"liebstoeckel": { "deck": "<id>", "server": "<api>" }`. Committed with the deck,
 *  so every clone of the folder, on any machine, is linked. */
export interface DeckField {
  deck: string;
  /** The control plane, when it is not the default. */
  server?: string;
}

/** Where a command found the deck it acts on. */
export type DeckFrom = "package.json" | "sync-state" | "name";

const packageJsonPath = (deckDir: string) => join(deckDir, "package.json");

const isPlainObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** The package.json, parsed, or null when there is none or it is not a JSON object
 *  (a half-resolved merge, say: the commands that need it say so themselves). */
function readPackageJson(deckDir: string): Record<string, unknown> | null {
  let text: string;
  try {
    text = readFileSync(packageJsonPath(deckDir), "utf8");
  } catch {
    return null;
  }
  try {
    const parsed = JSON.parse(text.replace(/^﻿/, "")) as unknown;
    return isPlainObject(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/** The deck the folder's package.json names, or null when it names none. A field
 *  that is there but malformed is an error: guessing past it could sync the wrong deck. */
export function readDeckField(deckDir: string): DeckField | null {
  const pkg = readPackageJson(deckDir);
  const field = pkg?.liebstoeckel;
  if (!isPlainObject(field) || field.deck === undefined) return null;
  const { deck, server } = field;
  const badDeck = typeof deck !== "string" || !/^[\w-]{1,200}$/.test(deck);
  const badServer = server !== undefined && (typeof server !== "string" || !/^https?:\/\/[^\s]+$/.test(server));
  if (badDeck || badServer) {
    throw new CliError(`package.json has a liebstoeckel.${badDeck ? "deck" : "server"} that is not a ${badDeck ? "deck id" : "http(s) URL"}`, {
      code: "invalid_deck_field",
      hint: 'it reads "liebstoeckel": { "deck": "<deck id>" }, with "server": "<https://app-host>" when the deck is not on the default server',
    });
  }
  return { deck, ...(server ? { server: (server as string).replace(/\/+$/, "") } : {}) };
}

export type DeckFieldWrite = "written" | "unchanged" | "missing" | "invalid";

/**
 * Write the deck id (and the server, when it is not the default) into the folder's
 * package.json, keeping every other key, the key order, the indentation, the line
 * endings and whether the file ends in a newline. Other keys under `liebstoeckel`
 * stay. A folder without a package.json, or with one that does not parse, is left
 * alone (`missing`, `invalid`): its link stays in the sync state on this machine.
 */
export function writeDeckField(deckDir: string, field: DeckField): DeckFieldWrite {
  const path = packageJsonPath(deckDir);
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    return "missing";
  }
  const bom = text.startsWith("﻿") ? "﻿" : "";
  const body = bom ? text.slice(1) : text;
  let pkg: unknown;
  try {
    pkg = JSON.parse(body);
  } catch {
    return "invalid";
  }
  if (!isPlainObject(pkg)) return "invalid";
  const current = pkg.liebstoeckel;
  if (current !== undefined && !isPlainObject(current)) return "invalid";
  const next: Record<string, unknown> = { ...(current ?? {}), deck: field.deck };
  if (field.server) next.server = field.server;
  else delete next.server;
  if (current && current.deck === next.deck && current.server === next.server) return "unchanged";
  // Assigning an existing key keeps its place; a new one goes last.
  pkg.liebstoeckel = next;
  const eol = body.includes("\r\n") ? "\r\n" : "\n";
  const indent = /^([ \t]+)"/m.exec(body)?.[1] ?? "  ";
  const trailing = /\r?\n$/.test(body) ? eol : "";
  writeFileSync(path, `${bom}${JSON.stringify(pkg, null, indent).replace(/\n/g, eol)}${trailing}`);
  return "written";
}

/** The field a folder linked to `deckId` on `api` should carry. */
export const deckFieldFor = (deckId: string, api: string): DeckField =>
  api && api !== DEFAULT_API ? { deck: deckId, server: api } : { deck: deckId };

export interface DeckLink {
  deckId: string;
  from: Exclude<DeckFrom, "name">;
  field: DeckField | null;
  state: SyncState | null;
}

/**
 * The cloud deck a folder is linked to: the package.json field first, then this
 * machine's sync state, or null when neither names one (`push` then falls back to
 * the folder's name). A field and a sync state that name different decks stop with
 * an error naming both, never a silent pick.
 */
export function resolveDeckLink(deckDir: string): DeckLink | null {
  const field = readDeckField(deckDir);
  const state = readSyncState(deckDir);
  if (field && state && field.deck !== state.deckId) {
    throw new CliError(
      `this folder's package.json names deck ${field.deck}, but this machine's sync state (.liebstoeckel/sync.json) is for deck ${state.deckId}`,
      {
        code: "deck_mismatch",
        hint:
          `to follow ${field.deck} (the committed field), delete .liebstoeckel/sync.json and run \`liebstoeckel pull\`; ` +
          `to stay with ${state.deckId}, set "liebstoeckel": { "deck": "${state.deckId}" } in package.json`,
        details: { packageJson: field.deck, syncState: state.deckId },
      },
    );
  }
  if (field) return { deckId: field.deck, from: "package.json", field, state };
  if (state) return { deckId: state.deckId, from: "sync-state", field: null, state };
  return null;
}

/** The sync state to work from: this machine's, or for a folder only the field links
 *  (a fresh clone) a new one with no checkpoint yet. Its first pull or push merges from
 *  the checkpoint the folder's files match (`adoptBase`), else from the start, keeping
 *  both sides. */
export function linkedState(link: DeckLink, cloud: { api: string; org?: string }): SyncState {
  // The workspace the deck was found in is kept, so the next run asks it first.
  if (link.state) return link.state.org || !cloud.org ? link.state : { ...link.state, org: cloud.org };
  return { deckId: link.deckId, api: cloud.api, ...(cloud.org ? { org: cloud.org } : {}), base: null, committed: null };
}

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** A server's origin (`https://host[:port]`), or null when it is not a URL the
 *  sign-in may travel to: https only, plain http only to this machine. */
export function serverOrigin(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol === "https:") return url.origin;
  if (url.protocol === "http:" && LOCAL_HOSTS.has(url.hostname)) return url.origin;
  return null;
}

/**
 * Check a server named by a folder's package.json before anything signed is sent.
 * The field is committed, so whoever wrote the repo chose it: the stored sign-in
 * (one server, one token) is only ever sent to the server it was made for. Throws
 * `insecure_server` for a field that is not https (or localhost), `server_mismatch`
 * when the field and the sign-in are on different origins.
 */
export function checkFieldServer(fieldServer: string, signedInApi: string): void {
  const field = serverOrigin(fieldServer);
  if (!field) {
    throw new CliError(`package.json names the server ${fieldServer}, which is not https; the sign-in is only sent over https (or to localhost)`, {
      code: "insecure_server",
      hint: 'set "liebstoeckel": { "server": "https://<app-host>" } in package.json',
      details: { server: fieldServer },
    });
  }
  let signedIn: string | null = null;
  try {
    signedIn = new URL(signedInApi).origin;
  } catch {
    // no usable sign-in: a mismatch like any other
  }
  if (field !== signedIn) {
    throw new CliError(`this folder's deck is on ${field}, but you are signed in to ${signedIn ?? signedInApi}; your sign-in is never sent to another server`, {
      code: "server_mismatch",
      hint: `liebstoeckel login --api ${field}`,
      details: { server: field, signedIn: signedIn ?? signedInApi },
    });
  }
}

/** Sign-in for a linked folder: `--api` first, then this machine's sync state, then
 *  the stored sign-in's. A server the package.json field names must be the stored
 *  sign-in's own (`checkFieldServer`); it is never a reason to send the token elsewhere. */
export async function linkedCloud(args: { api?: string; org?: string }, link: DeckLink): Promise<Cloud | null> {
  const creds = await loadCreds();
  if (!creds) return null;
  if (link.field?.server && !args.api) checkFieldServer(link.field.server, creds.api);
  return cloudFromCreds(args, link.state);
}

/** Give a folder linked only by its sync state the field, so its next commit links
 *  every clone. Only with edit access: the field is a change the pull uploads. */
export function addMissingDeckField(deckDir: string, link: DeckLink, cloud: Cloud, role: SyncAccess["role"]): DeckFieldWrite | null {
  if (link.field || role !== "edit") return null;
  return writeDeckField(deckDir, deckFieldFor(link.deckId, cloud.api));
}

// ---- local files --------------------------------------------------------------

/** The deck folder's source files, by the same rules the server applies, minus
 *  files Git ignores and credential files (see `listDeckSources`). A source file
 *  over the size cap is an error, never left out: leaving it out would read as a
 *  deletion and remove it from the live deck. */
export function readLocalTree(deckDir: string, listing: SourceListing = listDeckSources(deckDir)): FileTree {
  const tree: FileTree = {};
  const tooLarge: string[] = [];
  for (const rel of listing.paths) {
    let text: string;
    try {
      text = readFileSync(join(deckDir, rel), "utf8");
    } catch {
      continue;
    }
    if (new TextEncoder().encode(text).length > MAX_SOURCE_BYTES) tooLarge.push(rel);
    else tree[rel] = text;
  }
  if (tooLarge.length > 0) {
    throw new SyncError(`source files over ${MAX_SOURCE_BYTES / 1024} KB cannot be synced: ${tooLarge.join(", ")}`);
  }
  return tree;
}

/** The server's stable code for files refused because they look like they hold
 *  credentials, and the CLI's for the same check made before uploading. */
export const SECRET_FOUND = "secret_found";

/** Refuse to upload sources that look like they hold credentials: every file and
 *  line in the message and in `findings` (never the value). Returns the weaker
 *  matches, which are uploaded but worth a warning. */
export function checkSecrets(tree: FileTree): ReturnType<typeof publicFindings> {
  const findings = scanTree(tree);
  const blocking = findings.filter((f) => f.strength === "block");
  if (blocking.length > 0) {
    const where = blocking.map((f) => `${f.path}:${f.line} (${f.kind})`).join(", ");
    throw new CliError(`refusing to sync files that look like they hold credentials: ${where}`, {
      code: SECRET_FOUND,
      hint: "remove the value (read it from an environment variable instead) or add the file to .gitignore, then try again",
      details: { findings: publicFindings(blocking) },
    });
  }
  return publicFindings(findings);
}

/** Print warnings for weaker secret matches (stderr: never in the JSON document). */
export function warnSecrets(warnings: ReturnType<typeof publicFindings>): void {
  for (const w of warnings) console.error(`  warning: ${w.path}:${w.line} looks like ${w.kind}; synced anyway, check it is not a real credential`);
}

/** Only safe source paths, whatever a server sent. */
export function safeTree(tree: FileTree): FileTree {
  return Object.fromEntries(Object.entries(tree).filter(([p, t]) => isSyncPath(p) && typeof t === "string"));
}

/** The absolute path for a deck-relative path, refusing anything that would
 *  land outside the deck folder. `image`: the path is one of the deck's images
 *  (an image extension instead of a source one). */
function insideDeck(deckDir: string, path: string, image = false): string {
  const root = resolve(deckDir);
  const abs = resolve(root, path);
  if (!(image ? isImagePath(path) : isSyncPath(path)) || !abs.startsWith(root + sep)) throw new SyncError(`refusing to write outside the deck: ${path}`);
  // A symlinked folder (or file) on the way would lead outside the deck.
  let at = root;
  for (const segment of path.split("/")) {
    at = join(at, segment);
    try {
      if (lstatSync(at).isSymbolicLink()) throw new SyncError(`refusing to write through a symlink: ${path}`);
    } catch (err) {
      if (err instanceof SyncError) throw err;
      break; // does not exist yet: nothing below it can be a symlink
    }
  }
  return abs;
}

/** Write the differences between `from` (what is on disk) and `to`. */
export function writeTreeChanges(deckDir: string, from: FileTree, to: FileTree): string[] {
  const touched: string[] = [];
  for (const path of Object.keys(from)) {
    if (!(path in to)) {
      rmSync(insideDeck(deckDir, path), { force: true });
      touched.push(path);
    }
  }
  for (const [path, content] of Object.entries(to)) {
    if (from[path] === content) continue;
    const abs = insideDeck(deckDir, path);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, content);
    touched.push(path);
  }
  return touched.sort();
}

export function sameTree(a: FileTree, b: FileTree): boolean {
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((k) => a[k] === b[k]);
}

const MARKER = /^(<{7}|={7}|>{7})( |$)/m;

/** Files that still hold conflict markers. */
export function filesWithMarkers(tree: FileTree): string[] {
  return Object.keys(tree).filter((p) => MARKER.test(tree[p]!)).sort();
}

// ---- planning a pull (pure) -----------------------------------------------------

export type PullPlan =
  | { kind: "in-sync" }
  | { kind: "merged"; tree: FileTree; writeLocal: boolean; upload: boolean }
  | { kind: "conflict"; tree: FileTree; conflicts: FileConflict[] };

const omit = (tree: FileTree, paths: Set<string>): FileTree =>
  Object.fromEntries(Object.entries(tree).filter(([p]) => !paths.has(p)));

/** Decide how local files and the live files come together, given the base
 *  they last agreed on. On conflict, `tree` holds everything that merged plus
 *  the local version of each conflicting file (the caller adds markers). */
export function planPull(base: FileTree, local: FileTree, live: FileTree): PullPlan {
  if (sameTree(local, live)) return { kind: "in-sync" };
  const merged = mergeTrees(base, local, live);
  if (merged.ok) {
    return {
      kind: "merged",
      tree: merged.tree,
      writeLocal: !sameTree(merged.tree, local),
      upload: !sameTree(merged.tree, live),
    };
  }
  const conflicted = new Set(merged.conflicts.map((c) => c.path));
  const rest = mergeTrees(omit(base, conflicted), omit(local, conflicted), omit(live, conflicted));
  const tree: FileTree = rest.ok ? { ...rest.tree } : { ...omit(local, conflicted) };
  for (const path of conflicted) {
    const keep = local[path] ?? live[path];
    if (keep !== undefined) tree[path] = keep;
  }
  return { kind: "conflict", tree, conflicts: merged.conflicts };
}

/** `git merge-file` output with conflict markers for one file. */
export async function withMarkers(base: string, local: string, live: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "liebstoeckel-merge-"));
  try {
    const [l, b, r] = ["local", "base", "live"].map((n) => join(dir, n));
    await Promise.all([writeFile(l!, local), writeFile(b!, base), writeFile(r!, live)]);
    // Conflict markers come from the developer's own Git.
    const bin = Bun.which("git");
    if (!bin) throw new SyncError("writing conflict markers needs Git installed (git merge-file)");
    const proc = Bun.spawn([bin, "merge-file", "-p", "-L", "local", "-L", "base", "-L", "live", l!, b!, r!], {
      stdout: "pipe",
      stderr: "pipe",
    });
    const out = await new Response(proc.stdout).text();
    const code = await proc.exited;
    // The exit code is the number of conflicts (capped at 127); above that,
    // merge-file failed and printed nothing usable. Never write that over a file.
    if (code > 127 || (out === "" && (local !== "" || live !== ""))) {
      throw new SyncError(`git merge-file failed (${code}): ${(await new Response(proc.stderr).text()).trim()}`);
    }
    return out;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

// ---- talking to the control plane and the sync service ---------------------------

export interface Cloud {
  api: string;
  token: string;
  org?: string;
}

export interface SyncAccess {
  url: string;
  wsUrl: string;
  grant: string;
  role: "edit" | "read";
  expiresAt: number;
  /** Set when the deck would be editable but the account may not write yet,
   *  e.g. because it has not accepted the terms: the sentence says why and how. */
  readOnly?: { error: string; code: string; url?: string };
}

export class SyncError extends Error {
  constructor(
    message: string,
    readonly status = 0,
  ) {
    super(message);
  }
}

/** The server's stable code for a base checkpoint it no longer has. */
export const HISTORY_RESET = "history_reset";

/** The checkpoint a folder was based on is gone: the deck's history was purged,
 *  or compacted longer ago than old ids are kept. */
export class HistoryReset extends SyncError {
  constructor(
    message: string,
    readonly head: string | null,
  ) {
    super(message, 410);
  }
}

export async function cloudFromCreds(args: { api?: string; org?: string }, state?: SyncState | null): Promise<Cloud | null> {
  const creds = await loadCreds();
  if (!creds) return null;
  const api = (args.api ?? state?.api ?? creds.api ?? "").replace(/\/+$/, "");
  if (!api) return null;
  return { api, token: creds.token, org: resolveOrg(args, state?.org ?? creds.org) };
}

/** Get (or with `enable`, first turn on) live-source access for a deck. */
export async function sourceAccess(cloud: Cloud, deckId: string, enable: boolean): Promise<SyncAccess> {
  const headers: Record<string, string> = { authorization: `Bearer ${cloud.token}` };
  if (cloud.org) headers["x-org-slug"] = cloud.org;
  const res = await fetch(`${cloud.api}/api/v1/decks/${encodeURIComponent(deckId)}/source`, {
    method: enable ? "POST" : "GET",
    headers,
  });
  if (!res.ok) {
    const terms = await termsFailure(res);
    if (terms) throw terms;
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    throw new SyncError(body.error ?? `source access failed (${res.status})`, res.status);
  }
  return (await res.json()) as SyncAccess;
}

/** The refusal for a deck id no workspace answered for. `org` is the one workspace
 *  asked when it was fixed (by `--org` or this machine's sync state); without it,
 *  every workspace of the user was asked. */
export function deckNotFound(deckId: string, org: string | null): CliError {
  return new CliError(org ? `no deck ${deckId} in the workspace ${org}` : `no deck ${deckId} in any of your workspaces`, {
    code: "not_found",
    hint: org
      ? "if it is in another workspace, name it with --org <slug> (`liebstoeckel orgs` lists yours)"
      : "check the deck id in package.json, and that this account is a member of the deck's workspace (`liebstoeckel orgs` lists yours); --org <slug> names a workspace",
    details: { deckId, ...(org ? { org } : {}) },
  });
}

/**
 * The workspace that holds a deck, among all of the user's. Deck ids are unique, so
 * a folder's id is enough to find it: a clone of a deck in a team needs no slug
 * written anywhere (slugs can be renamed). `tried` is the workspace already asked;
 * without one, the account's default (the listing's active one) counts as asked.
 * Only reads, and only on the server the sign-in is for. Null when none holds it.
 */
export async function findDeckOrg(cloud: Cloud, deckId: string, tried?: string): Promise<string | null> {
  const auth = { authorization: `Bearer ${cloud.token}` };
  const res = await fetch(`${cloud.api}/api/v1/orgs`, { headers: auth });
  if (!res.ok) {
    const terms = await termsFailure(res);
    if (terms) throw terms;
    return null;
  }
  const list = (await res.json().catch(() => ({}))) as { active?: { slug?: string }; orgs?: Array<{ slug?: unknown }> };
  const skip = tried ?? list.active?.slug;
  const slugs = (list.orgs ?? []).map((o) => o.slug).filter((s): s is string => typeof s === "string" && s !== skip);
  const holds = await Promise.all(
    slugs.map(async (slug) => {
      const r = await fetch(`${cloud.api}/api/v1/decks/${encodeURIComponent(deckId)}`, { headers: { ...auth, "x-org-slug": slug } });
      await r.body?.cancel();
      return r.ok;
    }),
  );
  return slugs.find((_, i) => holds[i]) ?? null;
}

/**
 * Live-source access for a linked folder's deck, and the workspace it is in. When
 * neither `--org` nor this machine's sync state fixes the workspace (`pinned`) and
 * the default one has no such deck, the user's other workspaces are searched: a
 * fresh clone of a deck in a team finds it by its id alone. A workspace that holds
 * the deck but has no live source for it answers as before.
 */
export async function linkedAccess(cloud: Cloud, deckId: string, pinned: boolean): Promise<{ cloud: Cloud; access: SyncAccess }> {
  try {
    return { cloud, access: await sourceAccess(cloud, deckId, false) };
  } catch (err) {
    if (!(err instanceof SyncError) || err.status !== 404 || /live source/i.test(err.message)) throw err;
    if (pinned) throw deckNotFound(deckId, cloud.org ?? null);
    const org = await findDeckOrg(cloud, deckId, cloud.org);
    if (!org) throw deckNotFound(deckId, null);
    const found = { ...cloud, org };
    return { cloud: found, access: await sourceAccess(found, deckId, false) };
  }
}

/** Whether a linked folder's workspace is fixed: by `--org`, or by the workspace
 *  this machine's sync state recorded. The account's default does not fix it. */
export const orgPinned = (args: { org?: string }, link: DeckLink): boolean => !!(args.org || link.state?.org);

/** One call to the sync service. A 503 means the deck is changing servers
 *  (a restart or a move), which takes seconds: wait and try again. A 426 means
 *  the service no longer speaks this CLI's protocol. */
async function syncCall<T>(access: SyncAccess, path: string, init: RequestInit = {}): Promise<{ status: number; body: T }> {
  for (let attempt = 1; ; attempt++) {
    const res = await fetch(withProtocol(`${access.url}${path}`), {
      ...init,
      headers: { authorization: `Bearer ${access.grant}`, "content-type": "application/json", ...(init.headers ?? {}) },
    });
    if (res.status === 503 && attempt < 20) {
      await res.body?.cancel();
      await Bun.sleep(Math.min(5, Number(res.headers.get("retry-after")) || 1) * 1000);
      continue;
    }
    const body = (await res.json().catch(() => ({}))) as T;
    if (res.status === 426) {
      const message = (body as { error?: string }).error ?? "the sync service no longer supports this CLI";
      throw new SyncError(`${message} Run \`liebstoeckel update\`.`, 426);
    }
    return { status: res.status, body };
  }
}

export interface LiveFiles {
  commit: string | null;
  files: FileTree;
  /** The deck's images: path -> content hash (from the document's manifest). */
  images: Record<string, string>;
}

/** The images a server named, keeping only safe paths and well-formed hashes. */
function safeImages(raw: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  for (const [path, r] of Object.entries(raw as Record<string, unknown>)) {
    const hash = r && typeof r === "object" ? (r as { hash?: unknown }).hash : undefined;
    if (isImagePath(path) && typeof hash === "string" && IMAGE_HASH.test(hash)) out[path] = hash;
  }
  return out;
}

/** The content hash a deck image is known by: sha256, base64url, 22 characters. */
export const imageHash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("base64url").slice(0, 22);

/** Files at `commit`, or the live files. For the live files the server first
 *  checkpoints pending edits, so `commit` names exactly the returned files. */
export async function fetchFiles(access: SyncAccess, commit?: string): Promise<LiveFiles> {
  const q = commit ? `?commit=${encodeURIComponent(commit)}` : "?checkpoint=1";
  const { status, body } = await syncCall<{ commit: string | null; files?: FileTree; assets?: unknown; error?: string; code?: string; head?: string | null }>(access, `/files${q}`);
  if (status === 410 && body.code === HISTORY_RESET) throw new HistoryReset(body.error ?? "the deck's history was reset", body.head ?? null);
  if (status !== 200) throw new SyncError(body.error ?? `could not read files (${status})`, status);
  return { commit: body.commit, files: safeTree(body.files ?? {}), images: safeImages(body.assets) };
}

/** One of the deck's images, checked against its hash. */
export async function fetchImage(access: SyncAccess, hash: string): Promise<Uint8Array> {
  for (let attempt = 1; ; attempt++) {
    const res = await fetch(withProtocol(`${access.url}/images/${hash}`), { headers: { authorization: `Bearer ${access.grant}` } });
    if (res.status === 503 && attempt < 20) {
      await res.body?.cancel();
      await Bun.sleep(1000);
      continue;
    }
    if (!res.ok) throw new SyncError(`could not read an image of the deck (${res.status})`, res.status);
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (imageHash(bytes) !== hash) throw new SyncError("an image of the deck did not match its hash");
    return bytes;
  }
}

/** The hash the deck knows the local file by (its own, or the one the deck stored it
 *  as, see `SyncState.promoted`), or null when there is none. */
export function localImageHash(deckDir: string, path: string, promoted: Record<string, string> = {}): string | null {
  try {
    const own = imageHash(new Uint8Array(readFileSync(insideDeck(deckDir, path, true))));
    return promoted[own] ?? own;
  } catch (err) {
    if (err instanceof SyncError) throw err;
    return null;
  }
}

/** Write one of the deck's pictures into the folder: inside the deck only, never
 *  through a symlink, and only bytes that match `hash`. */
export function writeDeckImage(deckDir: string, path: string, bytes: Uint8Array, hash: string): void {
  if (imageHash(bytes) !== hash) throw new SyncError(`an image of the deck did not match its hash: ${path}`);
  const abs = insideDeck(deckDir, path, true);
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, bytes);
}

/** Remove one of the deck's pictures from the folder (inside the deck only). */
export function removeDeckImage(deckDir: string, path: string): void {
  rmSync(insideDeck(deckDir, path, true), { force: true });
}

/**
 * Bring the folder's images to the live deck's: an image the folder lacks, or still
 * has as the base had it, is written; one the live deck dropped is removed when the
 * folder still has it as the base had it. An image changed in the folder is kept
 * and listed in `kept` (pictures do not merge: the next `push --source` sends it).
 * Paths stay inside the deck folder, never through a symlink.
 */
export async function pullImages(deckDir: string, base: Record<string, string>, live: Record<string, string>, access: SyncAccess, promoted: Record<string, string> = {}): Promise<{ written: string[]; removed: string[]; kept: string[] }> {
  const written: string[] = [];
  const removed: string[] = [];
  const kept: string[] = [];
  for (const [path, hash] of Object.entries(live)) {
    const local = localImageHash(deckDir, path, promoted);
    if (local === hash) continue;
    if (local !== null && local !== base[path]) {
      kept.push(path);
      continue;
    }
    writeDeckImage(deckDir, path, await fetchImage(access, hash), hash);
    written.push(path);
  }
  for (const [path, hash] of Object.entries(base)) {
    if (path in live) continue;
    if (localImageHash(deckDir, path, promoted) !== hash) continue;
    removeDeckImage(deckDir, path);
    removed.push(path);
  }
  return { written: written.sort(), removed: removed.sort(), kept: kept.sort() };
}

// ---- the folder's pictures, up to the deck ----------------------------------------

/** The largest file the sync service takes for one picture. */
export const MAX_IMAGE_UPLOAD_BYTES = 25 * 1024 * 1024;

/** The CLI's stable code for pictures it cannot carry to the cloud deck; each one is
 *  in `details.images` as `{ path, code, error }`. */
export const IMAGE_REFUSED = "image_refused";

/** What the sync service answers for an uploaded picture. */
export interface UploadedImage {
  hash: string;
  type: string;
  bytes: number;
  width: number;
  height: number;
  /** The file's own bytes, unchanged. */
  kept: boolean;
  /** Made smaller (pixels or bytes). */
  smaller: boolean;
  from?: { bytes: number; width: number; height: number };
  /** Who the upload is credited to (the grant's account). */
  by?: string;
}

export type ImageUpload = ({ ok: true } & UploadedImage) | { ok: false; code: string; error: string };

/** Upload one picture of a deck folder for the deck (`?via=import`): kept as it is
 *  when it is clean and within the caps, else encoded again in its own format. Waits
 *  out the service's upload limit (`onWait` is told how long) and a deck changing servers. */
export async function uploadImage(access: SyncAccess, bytes: Uint8Array, onWait?: (seconds: number) => void): Promise<ImageUpload> {
  for (let attempt = 1; ; attempt++) {
    const res = await fetch(withProtocol(`${access.url}/images?via=import`), {
      method: "POST",
      headers: { authorization: `Bearer ${access.grant}`, "content-type": "application/octet-stream" },
      body: bytes as Uint8Array<ArrayBuffer>,
    });
    const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if ((res.status === 429 || res.status === 503) && attempt < 30) {
      const wait = Math.min(120, Number(res.headers.get("retry-after")) || (res.status === 429 ? 60 : 2));
      if (res.status === 429) onWait?.(wait);
      await Bun.sleep(wait * 1000);
      continue;
    }
    if (res.status === 426) throw new SyncError(`${String(body.error ?? "the sync service no longer supports this CLI")} Run \`liebstoeckel update\`.`, 426);
    if (res.ok && typeof body.hash === "string" && IMAGE_HASH.test(body.hash)) {
      const n = (v: unknown) => (typeof v === "number" && Number.isSafeInteger(v) ? v : 0);
      const from = body.from as Record<string, unknown> | undefined;
      return {
        ok: true,
        hash: body.hash,
        type: String(body.type),
        bytes: n(body.bytes),
        width: n(body.width),
        height: n(body.height),
        kept: body.kept === true,
        smaller: body.smaller === true,
        ...(from ? { from: { bytes: n(from.bytes), width: n(from.width), height: n(from.height) } } : {}),
        ...(typeof body.by === "string" ? { by: body.by } : {}),
      };
    }
    if (typeof body.code === "string" && typeof body.error === "string" && res.status < 500) return { ok: false, code: body.code, error: body.error };
    throw new SyncError(typeof body.error === "string" ? body.error : `could not upload a picture (${res.status})`, res.status);
  }
}

/** A refusal of one picture: its path, a stable code and a sentence. */
export interface ImageRefusal {
  path: string;
  code: string;
  error: string;
}

const EXT_KIND: Record<string, string> = { ".jpg": "jpeg", ".jpeg": "jpeg", ".png": "png", ".webp": "webp", ".gif": "gif" };

/** What can be told about a folder's picture without decoding it: too large to send, not
 *  a picture, a format the cloud deck does not keep, or a name that says another type.
 *  Null when it may be sent. */
export async function imageFileProblem(path: string, bytes: Uint8Array): Promise<Omit<ImageRefusal, "path"> | null> {
  if (bytes.length > MAX_IMAGE_UPLOAD_BYTES) return { code: "too_large", error: `it is ${(bytes.length / 1048576).toFixed(0)} MB; a picture can be up to 25 MB` };
  if (bytes.length === 0) return { code: "empty", error: "the file is empty" };
  const { sniffImage } = await import("@liebstoeckel/build/image");
  const kind = sniffImage(bytes);
  if (kind === "heic") return { code: "heic", error: "HEIC photos cannot be read; export it as JPEG first" };
  if (kind === "avif" || kind === "svg") return { code: "unsupported", error: `${kind.toUpperCase()} is not kept as a picture of a cloud deck; use a JPEG, PNG or WebP` };
  if (!kind) return { code: "not_an_image", error: "this is not a JPEG, PNG or WebP picture" };
  if (kind === "gif") return { code: "gif", error: `a GIF is not carried to a cloud deck; turn it into a WebP or PNG with \`liebstoeckel image add ${path}\` and import that file` };
  const named = EXT_KIND[path.slice(path.lastIndexOf(".")).toLowerCase()];
  if (named !== kind) {
    const ext = kind === "jpeg" ? ".jpg" : `.${kind}`;
    return { code: "wrong_name", error: `it holds a ${kind.toUpperCase()} picture; rename it to end in ${ext} (and its import)` };
  }
  return null;
}

/** All refused pictures in one error, so every one can be fixed before the next try. */
export function imagesRefused(refused: ImageRefusal[]): CliError {
  const list = refused.map((r) => `${r.path} (${r.error})`).join("; ");
  return new CliError(`${refused.length === 1 ? "a picture" : `${refused.length} pictures`} cannot go to the cloud deck: ${list}`, {
    code: IMAGE_REFUSED,
    hint: "fix or remove them (or add them to .gitignore), then push again; nothing was uploaded to the deck's files",
    details: { images: refused },
  });
}

export interface PushedImages {
  /** Pictures sent this time; `smaller` when the deck keeps a smaller copy. */
  uploaded: Array<{ path: string; smaller?: { from: number; to: number } }>;
  /** Pictures the deck already had. */
  unchanged: number;
}

/**
 * The folder's pictures as the import names them (path -> the hash the deck knows), with
 * every new or changed one uploaded first. Every file is checked before anything is
 * sent and all refusals come in one error; the deck's caps are the import's to check.
 * `promoted` gains each picture the deck stored encoded again.
 */
export async function uploadFolderImages(o: {
  deckDir: string;
  paths: string[];
  access: SyncAccess;
  /** Hashes the deck already names (live or at the base): never uploaded again. */
  known: Set<string>;
  promoted: Record<string, string>;
  progress?: (line: string) => void;
}): Promise<{ images: Record<string, string>; pushed: PushedImages; promoted: Record<string, string> }> {
  const { MAX_IMAGES } = await import("@liebstoeckel/dev-server/sync");
  if (o.paths.length > MAX_IMAGES) {
    throw imagesRefused([{ path: o.paths[MAX_IMAGES]!, code: "deck_cap", error: `the folder has ${o.paths.length} pictures; a cloud deck holds up to ${MAX_IMAGES}` }]);
  }
  const files: Array<{ path: string; bytes: Uint8Array; own: string }> = [];
  const refused: ImageRefusal[] = [];
  for (const path of o.paths) {
    const bytes = new Uint8Array(readFileSync(insideDeck(o.deckDir, path, true)));
    const own = imageHash(bytes);
    if (o.known.has(o.promoted[own] ?? own)) {
      files.push({ path, bytes, own });
      continue;
    }
    const problem = await imageFileProblem(path, bytes);
    if (problem) refused.push({ path, ...problem });
    else files.push({ path, bytes, own });
  }
  if (refused.length > 0) throw imagesRefused(refused);
  const promoted: Record<string, string> = {};
  const images: Record<string, string> = {};
  const pushed: PushedImages = { uploaded: [], unchanged: 0 };
  const todo = files.filter((f) => !o.known.has(o.promoted[f.own] ?? f.own));
  let done = 0;
  for (const f of files) {
    const known = o.promoted[f.own] ?? f.own;
    if (o.known.has(known)) {
      images[f.path] = known;
      if (known !== f.own) promoted[f.own] = known;
      pushed.unchanged++;
      continue;
    }
    done++;
    if (todo.length > 1) o.progress?.(`  uploading pictures ${done}/${todo.length}: ${f.path}`);
    const up = await uploadImage(o.access, f.bytes, (s) => o.progress?.(`  the upload limit is reached; waiting ${s} s`));
    if (!up.ok) {
      refused.push({ path: f.path, code: up.code, error: up.error });
      continue;
    }
    images[f.path] = up.hash;
    if (up.hash !== f.own) promoted[f.own] = up.hash;
    pushed.uploaded.push({ path: f.path, ...(up.smaller || !up.kept ? { smaller: { from: f.bytes.length, to: up.bytes } } : {}) });
  }
  // What was learned stays, also when another picture was refused: the next try sends less.
  Object.assign(o.promoted, promoted);
  if (refused.length > 0) throw imagesRefused(refused);
  return { images, pushed, promoted };
}

export async function fetchHistory(access: SyncAccess): Promise<CheckpointRecord[]> {
  const { status, body } = await syncCall<{ checkpoints: CheckpointRecord[] }>(access, "/history");
  if (status !== 200) throw new SyncError(`could not read history (${status})`, status);
  return body.checkpoints;
}

// ---- the merge base of a folder with no sync history -----------------------------

/** A text file's Git blob id: what `git hash-object` prints for it. */
export function blobId(text: string): string {
  const bytes = new TextEncoder().encode(text);
  return createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex");
}

export interface CheckpointHashes {
  commit: string;
  /** The checkpoint's source files: path -> Git blob id. */
  files: Record<string, string>;
}

/** A page of the newest checkpoints' file hashes (newest first), older than `before`
 *  when given; `next` continues the listing. Null when the server cannot list them
 *  (an older sync service): the caller then has no base, as before. */
export async function fetchCheckpointHashes(access: SyncAccess, before?: string): Promise<{ checkpoints: CheckpointHashes[]; next: string | null } | null> {
  const { status, body } = await syncCall<{ checkpoints?: CheckpointHashes[]; next?: string | null }>(
    access,
    `/trees${before ? `?before=${encodeURIComponent(before)}` : ""}`,
  );
  if (status !== 200 || !Array.isArray(body.checkpoints)) return null;
  return { checkpoints: body.checkpoints, next: body.next ?? null };
}

/** The source files of the deck folder as its Git repository last committed them
 *  (path, relative to the folder -> blob id), or null outside a repository. */
export async function committedHashes(deckDir: string): Promise<Record<string, string> | null> {
  let listed: Awaited<ReturnType<typeof git>>;
  try {
    listed = await git(deckDir, ["ls-tree", "-r", "-z", "HEAD", "."]);
  } catch {
    return null; // no Git installed
  }
  if (listed.code !== 0) return null;
  const out: Record<string, string> = {};
  for (const record of listed.out.split("\0")) {
    const tab = record.indexOf("\t");
    if (tab < 0) continue;
    const [mode, type, sha] = record.slice(0, tab).split(" ");
    const path = record.slice(tab + 1);
    if (type === "blob" && (mode === "100644" || mode === "100755") && sha && isSyncPath(path)) out[path] = sha;
  }
  return out;
}

/** How many pages of checkpoints a folder is compared with before giving up. */
const MATCH_PAGES = 8;

/**
 * The merge base for a folder with no sync history yet (a fresh clone, a copy): the
 * newest checkpoint whose source files are the folder's, either as they are now or as
 * the folder's Git repository last committed them. An unedited clone then catches up
 * without a conflict, an edited one merges its edits like any other. `committed` says
 * the folder's last Git commit already holds that checkpoint, so `sync commit` credits
 * only the edits after it. Null when no checkpoint matches: the first sync then merges
 * from nothing, and every file that differs gets conflict markers (never a silent pick).
 * Files the folder does not sync (ignored by Git, credential files) are left out of the
 * comparison on both sides, as the merge leaves them out.
 */
export async function matchCheckpoint(deckDir: string, local: FileTree, access: SyncAccess): Promise<{ commit: string; committed: boolean } | null> {
  const { exclusionOf } = await import("@liebstoeckel/dev-server/source-files");
  const known = new Map<string, boolean>();
  const synced = (p: string) => {
    let v = known.get(p);
    if (v === undefined) known.set(p, (v = isSyncPath(p) && exclusionOf(deckDir, p) === null));
    return v;
  };
  const mine = (files: Record<string, string>) => Object.fromEntries(Object.entries(files).filter(([p]) => synced(p)));
  const own = Object.fromEntries(Object.entries(local).map(([p, text]) => [p, blobId(text)]));
  const head = await committedHashes(deckDir);
  const committed = head ? mine(head) : null;
  const hasOwn = Object.keys(own).length > 0;
  const hasCommitted = !!committed && Object.keys(committed).length > 0;
  if (!hasOwn && !hasCommitted) return null;
  let before: string | undefined;
  for (let page = 0; page < MATCH_PAGES; page++) {
    const got = await fetchCheckpointHashes(access, before);
    if (!got) return null;
    for (const c of got.checkpoints) {
      const files = mine(c.files);
      const isCommitted = hasCommitted && sameTree(files, committed!);
      if ((hasOwn && sameTree(files, own)) || isCommitted) return { commit: c.commit, committed: isCommitted };
    }
    if (!got.next) return null;
    before = got.next;
  }
  return null;
}

/** A folder with no sync history takes the checkpoint it matches as its merge base
 *  (see `matchCheckpoint`); any other state is returned as it is. */
export async function adoptBase(deckDir: string, state: SyncState, access: SyncAccess, local?: FileTree): Promise<{ state: SyncState; matched?: string }> {
  if (state.base || state.pending) return { state };
  const found = await matchCheckpoint(deckDir, local ?? readLocalTree(deckDir), access);
  if (!found) return { state };
  return {
    state: { ...state, base: found.commit, committed: state.committed ?? (found.committed ? found.commit : null) },
    matched: found.commit,
  };
}

export type ImportOutcome =
  | { ok: true; commit: string; changed: boolean; warnings?: ReturnType<typeof publicFindings>; reset?: boolean }
  | { ok: false; conflicts: FileConflict[]; head: string | null; reset?: boolean };

/** `images`: the folder's pictures (path -> hash, each uploaded first); left out, the
 *  deck's pictures stay as they are. */
export async function importFiles(access: SyncAccess, base: string | null, files: FileTree, message?: string, images?: Record<string, string>): Promise<ImportOutcome> {
  const { status, body } = await syncCall<
    ImportOutcome & { reason?: string; code?: string; message?: string; error?: string; findings?: unknown; head?: string | null }
  >(access, "/import", {
    method: "POST",
    body: JSON.stringify({ base, files, message, ...(images ? { images } : {}) }),
  });
  if (status === 200) return body;
  if (status === 409) return { ok: false, conflicts: (body as { conflicts: FileConflict[] }).conflicts, head: (body as { head: string | null }).head };
  if (status === 410 && body.code === HISTORY_RESET) throw new HistoryReset(body.message ?? "the deck's history was reset", body.head ?? null);
  if (body.code === SECRET_FOUND) {
    throw new CliError(body.message ?? "the server refused files that look like they hold credentials", {
      code: SECRET_FOUND,
      hint: "remove the value (read it from an environment variable instead) or add the file to .gitignore, then try again",
      details: { findings: body.findings ?? [] },
    });
  }
  if (body.code === "deck_cap" || body.code === "image_invalid") {
    throw new CliError(body.message ?? "the cloud deck refused the folder's pictures", {
      code: body.code,
      hint: body.code === "deck_cap" ? "remove pictures from the folder (or add them to .gitignore), or make them smaller with `liebstoeckel image add`, then push again" : "rename or replace the picture, then push again",
    });
  }
  throw new SyncError(body.message ?? body.error ?? `import failed (${status})`, status);
}

export async function saveCheckpoint(access: SyncAccess, message?: string): Promise<string | null> {
  const { status, body } = await syncCall<{ commit: string | null }>(access, "/checkpoint", {
    method: "POST",
    body: JSON.stringify({ message }),
  });
  if (status !== 200) throw new SyncError(`could not save a version (${status})`, status);
  return body.commit;
}

// ---- the operations ------------------------------------------------------------------

export interface PullResult {
  kind: "in-sync" | "pulled" | "merged" | "conflict";
  written: string[];
  conflicts: FileConflict[];
  head: string | null;
  /** The checkpoint the folder was based on was gone (a purge or compaction), so
   *  the folder was merged two-way against the live files: identical files as
   *  they are, differing ones with conflict markers, nothing dropped. */
  reset?: boolean;
  /** Source files left out (ignored by Git, or credential files). */
  skipped?: SourceListing["skipped"];
  /** The deck's images written into the folder, removed from it, or kept because
   *  the folder's copy was changed. */
  images?: { written: string[]; removed: string[]; kept: string[] };
  /** Read access only: the folder has changes the live deck does not, and they stay
   *  in the folder (sharing them needs edit rights). */
  unshared?: boolean;
  /** The folder had no sync history (a fresh clone): the checkpoint it matched, which
   *  it was merged from. */
  matched?: string;
}

/** Bring local files and the live deck together. With read access nothing is
 *  uploaded: the cloud's edits come in, the folder's own stay where they are. */
export async function pullDeck(deckDir: string, state: SyncState, access: SyncAccess): Promise<PullResult> {
  const listing = listDeckSources(deckDir);
  const local = readLocalTree(deckDir, listing);
  const marked = filesWithMarkers(local);
  if (marked.length > 0) {
    throw new SyncError(`resolve the conflict markers first: ${marked.join(", ")}`);
  }
  // A folder with no sync history merges from the checkpoint it matches, if any.
  const adopted = await adoptBase(deckDir, state, access, local);
  state = adopted.state;
  // A resolved conflict: the local files now contain what `pending` brought.
  const baseCommit = state.pending ?? state.base;
  const live = await fetchFiles(access);
  let base: FileTree = {};
  let baseImages: Record<string, string> = {};
  let reset = false;
  if (baseCommit) {
    try {
      const at = await fetchFiles(access, baseCommit);
      base = at.files;
      baseImages = at.images;
    } catch (err) {
      if (!(err instanceof HistoryReset)) throw err;
      // The base is gone: merge against nothing, so files both sides have alike
      // stay, and every difference shows as a conflict rather than one side
      // silently winning.
      reset = true;
    }
  }
  const extra = {
    ...(reset ? { reset: true } : {}),
    ...(listing.skipped.length > 0 ? { skipped: listing.skipped } : {}),
    ...(adopted.matched && !reset ? { matched: adopted.matched } : {}),
  };
  // Files this folder does not sync (ignored by Git, credential files) are not the
  // folder's to change: the merge leaves them out, and an upload carries the live
  // version along, so a file created in the browser is never deleted by a pull.
  const { exclusionOf } = await import("@liebstoeckel/dev-server/source-files");
  const excluded = (tree: FileTree) => Object.keys(tree).filter((p) => exclusionOf(deckDir, p) !== null);
  const keepLive = Object.fromEntries(excluded(live.files).map((p) => [p, live.files[p]!]));
  const mine = (tree: FileTree) => omit(tree, new Set(excluded(tree)));
  const plan = planPull(mine(base), local, mine(live.files));
  if (plan.kind === "merged" && plan.upload) plan.tree = { ...plan.tree, ...keepLive };
  // The deck's images, beside the sources: written from the live deck, never merged.
  const images = await pullImages(deckDir, baseImages, live.images, access, state.promoted);
  const withImages = images.written.length || images.removed.length || images.kept.length ? { images } : {};

  if (plan.kind === "in-sync") {
    writeSyncState(deckDir, { ...state, base: live.commit, pending: null });
    const moved = images.written.length + images.removed.length > 0;
    return { kind: moved ? "pulled" : "in-sync", written: [], conflicts: [], head: live.commit, ...extra, ...withImages };
  }
  if (plan.kind === "merged") {
    const share = plan.upload && access.role === "edit";
    if (share) checkSecrets(omit(plan.tree, new Set(Object.keys(keepLive))));
    const written = plan.writeLocal ? writeTreeChanges(deckDir, local, omit(plan.tree, new Set(Object.keys(keepLive)))) : [];
    let head = live.commit;
    if (!share && plan.upload) {
      writeSyncState(deckDir, { ...state, base: head, pending: null });
      return { kind: "pulled", written, conflicts: [], head, unshared: true, ...extra, ...withImages };
    }
    if (share) {
      const imported = await importFiles(access, live.commit, plan.tree, "Merge local changes");
      if (!imported.ok) {
        // The live deck moved while we merged; the next pull picks it up.
        writeSyncState(deckDir, { ...state, base: reset ? live.commit : baseCommit, pending: null });
        return { kind: "conflict", written, conflicts: imported.conflicts, head: imported.head, ...extra, ...withImages };
      }
      head = imported.commit;
    }
    writeSyncState(deckDir, { ...state, base: head, pending: null });
    return { kind: share ? "merged" : "pulled", written, conflicts: [], head, ...extra, ...withImages };
  }

  // Conflicts: write everything that merged, plus markers where it did not.
  const tree = { ...plan.tree };
  for (const c of plan.conflicts) {
    // Both sides edited, or both added the file: markers show both versions.
    // A delete against an edit keeps the edited file; deleting it again and
    // pushing is how the deletion wins.
    if (c.kind === "content" || c.kind === "add") {
      tree[c.path] = await withMarkers(base[c.path] ?? "", local[c.path] ?? "", live.files[c.path] ?? "");
    }
  }
  const written = writeTreeChanges(deckDir, local, tree);
  writeSyncState(deckDir, { ...state, pending: live.commit });
  return { kind: "conflict", written, conflicts: plan.conflicts, head: live.commit, ...extra, ...withImages };
}

export interface CloneResult {
  /** The checkpoint the written files are, and the folder's merge base (null for a
   *  deck that has never been checkpointed). */
  commit: string | null;
  /** Source files written. */
  files: string[];
  /** The deck's pictures written. */
  images: string[];
  /** What became of the deck id in the package.json; null with read access, where
   *  the field would be a change the folder could not share. */
  packageJson: DeckFieldWrite | null;
}

/**
 * Write a cloud deck into a new folder (missing or empty) through the sync documents:
 * its source files and pictures, the package.json field (with edit access) and this
 * machine's sync state. With edit access the server checkpoints first, so the files
 * are exactly the base. A read grant cannot checkpoint, and the live files may hold
 * edits made after the last checkpoint: the clone then writes that checkpoint's files,
 * so files and base agree and the first pull brings the rest without a conflict.
 */
export async function cloneDeck(deckDir: string, access: SyncAccess, link: { deckId: string; api: string; org?: string }): Promise<CloneResult> {
  const live = await fetchFiles(access);
  const at = access.role !== "edit" && live.commit ? await fetchFiles(access, live.commit) : live;
  if (Object.keys(at.files).length === 0) {
    throw new CliError(`the deck ${link.deckId} has no source files to clone yet`, {
      code: "empty_deck",
      hint: "push them from the folder that has them with `liebstoeckel push --source`, then attach again",
    });
  }
  mkdirSync(deckDir, { recursive: true });
  const files = writeTreeChanges(deckDir, {}, at.files);
  const images = await pullImages(deckDir, {}, at.images, access);
  const packageJson = access.role === "edit" ? writeDeckField(deckDir, deckFieldFor(link.deckId, link.api)) : null;
  writeSyncState(deckDir, { deckId: link.deckId, api: link.api, ...(link.org ? { org: link.org } : {}), base: at.commit, committed: null, pending: null });
  return { commit: at.commit, files, images: images.written, packageJson };
}

/** Upload local files and pictures as an import based on the last synced checkpoint.
 *  `progress`: a line per picture while they upload (to stderr). */
export async function pushSourceFiles(
  deckDir: string,
  state: SyncState,
  access: SyncAccess,
  message?: string,
  opts: { progress?: (line: string) => void } = {},
): Promise<ImportOutcome & { images?: PushedImages }> {
  const listing = listDeckSources(deckDir);
  const local = readLocalTree(deckDir, listing);
  const marked = filesWithMarkers(local);
  if (marked.length > 0) throw new SyncError(`resolve the conflict markers first: ${marked.join(", ")}`);
  const warnings = checkSecrets(local);
  // The first push links the folder: what it uploaded is already in the developer's
  // history, so it is also where `sync commit` starts crediting.
  const first = state.base === null && state.committed === null;
  // A folder with no sync history merges from the checkpoint it matches, if any.
  state = (await adoptBase(deckDir, state, access, local)).state;
  // Files this folder does not sync must not read as deleted: send them as they
  // were at the base, so the merge keeps whatever the live deck has.
  const baseCommit = state.pending ?? state.base;
  const { exclusionOf } = await import("@liebstoeckel/dev-server/source-files");
  let upload = local;
  let base: LiveFiles | null = null;
  if (baseCommit) {
    base = await fetchFiles(access, baseCommit).catch(() => null);
    const kept = base ? Object.entries(base.files).filter(([p]) => !(p in local) && exclusionOf(deckDir, p) !== null) : [];
    if (kept.length > 0) upload = { ...local, ...Object.fromEntries(kept) };
  }
  // The pictures: every new or changed one uploaded first, then named with the files.
  const live = await fetchFiles(access).catch(() => null);
  const known = new Set([...Object.values(base?.images ?? {}), ...Object.values(live?.images ?? {})]);
  const promoted = { ...(state.promoted ?? {}) };
  let pictures: Awaited<ReturnType<typeof uploadFolderImages>>;
  try {
    pictures = await uploadFolderImages({ deckDir, paths: listing.images, access, known, promoted, progress: opts.progress });
  } catch (err) {
    // What the uploads taught is kept for the next try.
    if (Object.keys(promoted).length > Object.keys(state.promoted ?? {}).length) writeSyncState(deckDir, { ...state, promoted });
    throw err;
  }
  const images = { ...pictures.images };
  for (const [p, h] of Object.entries(base?.images ?? {})) if (!(p in images) && exclusionOf(deckDir, p) !== null) images[p] = h;
  // Only the hashes of pictures still in the folder are worth remembering.
  const remembered = Object.fromEntries(Object.entries(promoted).filter(([, stored]) => Object.values(images).includes(stored)));
  let outcome: ImportOutcome;
  try {
    outcome = await importFiles(access, baseCommit, upload, message, images);
  } catch (err) {
    if (!(err instanceof HistoryReset)) throw err;
    // The base is gone: merge against the live files as they are, two-way. Files
    // both sides have alike, or only one side has, go through; files that differ
    // come back as conflicts for `pull` to mark.
    const retried = await importFiles(access, null, local, message, pictures.images);
    outcome = { ...retried, reset: true };
  }
  if (outcome.ok && warnings.length > 0 && !outcome.warnings) outcome = { ...outcome, warnings };
  if (outcome.ok) {
    writeSyncState(deckDir, { ...state, base: outcome.commit, pending: null, committed: first ? (state.committed ?? outcome.commit) : state.committed, promoted: remembered });
  } else if (Object.keys(remembered).length > 0) {
    writeSyncState(deckDir, { ...state, promoted: remembered });
  }
  const pushed = pictures.pushed.uploaded.length + pictures.pushed.unchanged > 0 ? { images: pictures.pushed } : {};
  return { ...outcome, ...pushed };
}

// ---- git: status and attributed commits -------------------------------------------------

async function git(deckDir: string, args: string[], stdin?: string): Promise<{ code: number; out: string; err: string }> {
  const proc = Bun.spawn(["git", "-C", deckDir, ...args], {
    stdin: stdin === undefined ? "ignore" : new Blob([stdin]),
    stdout: "pipe",
    stderr: "pipe",
  });
  const [out, err, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { code, out, err };
}

/** Checkpoints after `from` up to and including `to` (oldest first). */
export function checkpointsBetween(history: CheckpointRecord[], from: string | null, to: string | null): CheckpointRecord[] {
  // An id from before a history rewrite still names its checkpoint (`was`).
  const at = (id: string) => {
    const found = findCheckpoint(history, id);
    return found ? history.indexOf(found) : -1;
  };
  const end = to ? at(to) : history.length - 1;
  if (end < 0) return [];
  const start = from ? at(from) + 1 : 0;
  return history.slice(Math.max(0, start), end + 1);
}

/** The commit message crediting everyone in `checkpoints` except `self`. */
export function attributedMessage(checkpoints: CheckpointRecord[], selfEmail: string | null, subject = "Live edits from liebstoeckel"): string {
  const seen = new Map<string, string>();
  for (const c of checkpoints) {
    for (const a of c.authors) {
      const key = a.email.toLowerCase();
      if (selfEmail && key === selfEmail.toLowerCase()) continue;
      if (key === "checkpoints@liebstoeckel.app") continue;
      const clean = (v: string) => v.replace(/[<>\r\n\0]/g, "").trim();
      if (!seen.has(key)) seen.set(key, `${clean(a.name)} <${clean(a.email)}>`);
    }
  }
  const trailers = [...seen.values()].map((v) => `Co-authored-by: ${v}`);
  return trailers.length > 0 ? `${subject}\n\n${trailers.join("\n")}\n` : `${subject}\n`;
}

export interface SyncCommitResult {
  committed: boolean;
  message: string;
  checkpoint: string | null;
}

/** Commit the deck folder, crediting the other editors since the last `sync commit`. */
export async function syncCommit(deckDir: string, state: SyncState, access: SyncAccess): Promise<SyncCommitResult> {
  const inRepo = await git(deckDir, ["rev-parse", "--is-inside-work-tree"]);
  if (inRepo.code !== 0) throw new SyncError("not inside a Git repository");
  // A fresh clone whose last commit holds a checkpoint credits only the edits after it.
  state = (await adoptBase(deckDir, state, access)).state;
  // When the folder matches the live deck, save a version first so edits
  // since the last checkpoint are credited too.
  let upTo = state.base;
  const live = await fetchFiles(access);
  if (sameTree(readLocalTree(deckDir), live.files) && access.role === "edit") {
    upTo = (await saveCheckpoint(access, "Save version for a local commit")) ?? upTo;
  }
  const history = await fetchHistory(access);
  const email = (await git(deckDir, ["config", "user.email"])).out.trim() || null;
  const message = attributedMessage(checkpointsBetween(history, state.committed, upTo), email);
  await git(deckDir, ["add", "-A", "--", "."]);
  const staged = await git(deckDir, ["diff", "--cached", "--quiet", "--", "."]);
  if (staged.code === 0) {
    writeSyncState(deckDir, { ...state, base: upTo, committed: upTo });
    return { committed: false, message, checkpoint: upTo };
  }
  // Only the deck folder: anything else the developer staged stays staged.
  const commit = await git(deckDir, ["commit", "-q", "-F", "-", "--", "."], message);
  if (commit.code !== 0) throw new SyncError(`git commit failed: ${commit.err.trim()}`);
  writeSyncState(deckDir, { ...state, base: upTo, committed: upTo });
  return { committed: true, message, checkpoint: upTo };
}
