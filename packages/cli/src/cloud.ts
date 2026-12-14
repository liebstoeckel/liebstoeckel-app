// `liebstoeckel login` + `liebstoeckel push` + `liebstoeckel orgs`, the cloud
// path. login runs the OAuth 2.0 device-authorization grant
// (RFC 8628) against the control plane's /api/auth/device/* endpoints; push
// uploads a single-file deck to the versioned /api/v1/decks with the resulting
// bearer token; orgs lists/sets the active organization decks are pushed into.
import { defineCommand } from "citty";
import { existsSync, readdirSync } from "node:fs";
import { basename, dirname, join, resolve, sep } from "node:path";
import { bunBin } from "./bun";
import { loadCreds, resolveOrg, saveCreds, serverOrigin, signedInApi } from "./creds";
import { CliError, bodyExcerpt, reporting, termsFailure, usageError, wantsJson } from "./output";
import type { DeckFieldWrite, DeckFrom } from "./source";

const CLIENT_ID = "liebstoeckel-cli";

/** Shared `--api` / `--org` args for the cloud commands. */
export const CLOUD_ARGS = {
  api: { type: "string" as const, description: "control-plane host (or LIEBSTOECKEL_API)", valueHint: "https://app-host" },
  org: { type: "string" as const, description: "organization slug", valueHint: "slug" },
};

/** The shared `--json` option of the cloud commands that report a result. */
export const JSON_ARG = { type: "boolean" as const, description: "machine-readable JSON output (default when piped)" };

/** Failure for a cloud command that has no API to talk to. The hosted control
 *  plane is not generally available yet, so OSS users see "coming soon" instead
 *  of a bare auth error that looks like a bug. */
export function notLoggedIn(): never {
  throw new CliError("not logged in", {
    code: "not_logged_in",
    hint: "liebstoeckel cloud is coming soon; run `liebstoeckel login --api <https://app-host>` once a control plane is available",
  });
}

/** The failure for a non-2xx control-plane answer. `forbidden` says what a 403
 *  means for this call; the server's body is cut short, it is only a clue. */
export async function httpFailure(res: Response, what: string, forbidden?: string): Promise<CliError> {
  const terms = await termsFailure(res);
  if (terms) return terms;
  if (res.status === 401) {
    return new CliError("session expired", { code: "session_expired", hint: "run `liebstoeckel login` again" });
  }
  if (res.status === 403 && forbidden) return new CliError(forbidden, { code: "forbidden" });
  if (res.status === 404) return new CliError(`${what}: not found`, { code: "not_found" });
  return new CliError(`${what}: ${res.status} ${await bodyExcerpt(res)}`.trim(), { code: "request_failed" });
}

export { resolveOrg } from "./creds";


/** Default `push` target when no path is given: the single built `.html` in
 *  `./dist` (the deck slug, e.g. `dist/poll-demo.html`), preferring `index.html`
 *  if several exist. The server derives the title from the file's own `<title>`,
 *  so the CLI no longer parses it. */
function defaultDeckHtml(): string | null {
  const dir = resolve("dist");
  if (!existsSync(dir)) return null;
  const htmls = readdirSync(dir).filter((f) => /\.html?$/i.test(f));
  if (htmls.length === 1) return join("dist", htmls[0]!);
  if (htmls.includes("index.html")) return join("dist", "index.html");
  return null;
}

/** The deck name from the build path: the folder above `dist/`, else the parent
 *  folder (so `…/my-talk/dist/index.html` → "my-talk", never "index"). */
function deckNameFromPath(absFile: string): string | null {
  const parts = absFile.split(sep);
  const di = parts.lastIndexOf("dist");
  if (di > 0) return parts[di - 1] ?? null;
  return basename(dirname(absFile)) || null;
}

/** The deck folder a built file belongs to: the folder above `dist/`, else the
 *  file's own folder. */
function deckDirFromPath(absFile: string): string {
  const parts = absFile.split(sep);
  const di = parts.lastIndexOf("dist");
  return di > 0 ? parts.slice(0, di).join(sep) || sep : dirname(absFile);
}

/** A stable, url-safe deck key from a name (re-push upserts by it). */
export function slugifyKey(name: string): string {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 60) || "deck"
  );
}

export async function runLogin(api: string): Promise<void> {
  if (!api) {
    throw usageError(
      "no control plane given: liebstoeckel login --api <https://app-host>",
      "liebstoeckel cloud is coming soon; this command needs a hosted control plane",
    );
  }
  // The device flow ends with a token, so plain http is only for this machine.
  if (!serverOrigin(api)) {
    throw new CliError(`${api} is not https; the sign-in is only sent over https (or to localhost)`, {
      code: "insecure_server",
      hint: "liebstoeckel login --api https://<app-host>",
      details: { server: api },
    });
  }

  const codeRes = await fetch(`${api}/api/auth/device/code`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ client_id: CLIENT_ID, scope: "decks" }),
  });
  if (!codeRes.ok) throw await httpFailure(codeRes, "could not start login");
  const dc = (await codeRes.json()) as {
    device_code: string;
    user_code: string;
    verification_uri: string;
    verification_uri_complete?: string;
    expires_in?: number;
    interval?: number;
  };

  const verify = dc.verification_uri_complete ?? dc.verification_uri;
  console.log(`\n  To sign in, open this URL in your browser:\n\n    ${verify}\n`);
  if (!dc.verification_uri_complete) console.log(`  and enter the code:  ${dc.user_code}\n`);
  console.log("  Waiting for approval…");

  const intervalMs = (dc.interval ?? 5) * 1000;
  const deadline = Date.now() + (dc.expires_in ?? 600) * 1000;
  while (Date.now() < deadline) {
    await Bun.sleep(intervalMs);
    const tRes = await fetch(`${api}/api/auth/device/token`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        grant_type: "urn:ietf:params:oauth:grant-type:device_code",
        device_code: dc.device_code,
        client_id: CLIENT_ID,
      }),
    });
    const t = (await tRes.json().catch(() => ({}))) as {
      access_token?: string;
      error?: string;
      error_description?: string;
    };
    if (tRes.ok && t.access_token) {
      // Preserve any previously chosen default org.
      const prev = await loadCreds();
      await saveCreds({ api, token: t.access_token, org: prev?.api === api ? prev.org : undefined });
      console.log("\n✓ logged in. Credentials saved to ~/.config/liebstoeckel/credentials.json\n");
      return;
    }
    // RFC 8628: keep polling while pending / told to slow down.
    if (t.error && t.error !== "authorization_pending" && t.error !== "slow_down") {
      throw new CliError(`${t.error}${t.error_description ? `: ${t.error_description}` : ""}`, { code: "login_failed" });
    }
  }
  throw new CliError("login timed out", { code: "login_failed", hint: "run `liebstoeckel login` again" });
}

export const loginCommand = defineCommand({
  meta: { name: "login", description: "sign in to liebstoeckel cloud (device flow), coming soon" },
  args: { api: CLOUD_ARGS.api },
  run: ({ args }) => reporting(false, () => runLogin((args.api ?? process.env.LIEBSTOECKEL_API ?? "").replace(/\/+$/, ""))),
});

export const pushCommand = defineCommand({
  meta: { name: "push", description: "upload/update a deck to liebstoeckel cloud, coming soon" },
  args: {
    deck: { type: "positional", required: false, description: "deck .html (default: ./dist)", valueHint: "deck.html" },
    title: { type: "string", description: "override the deck title", valueHint: "t" },
    name: { type: "string", description: "deck key for re-push upsert", valueHint: "key" },
    new: { type: "boolean", description: "force a fresh deck (new key)" },
    folder: { type: "string", description: 'folder for a new deck, created if missing (e.g. "Sales/Q4")', valueHint: "path" },
    source: { type: "boolean", description: "also upload the deck's source files for live editing, coming soon" },
    dir: { type: "string", description: "deck source folder for --source (default: .)", valueHint: "deck" },
    org: CLOUD_ARGS.org,
    api: CLOUD_ARGS.api,
    json: JSON_ARG,
  },
  run: ({ args }) => {
    const json = wantsJson(args.json);
    return reporting(json, () => runPush(args, json));
  },
});

async function runPush(args: {
  deck?: string;
  title?: string;
  name?: string;
  new?: boolean;
  folder?: string;
  source?: boolean;
  dir?: string;
  org?: string;
  api?: string;
}, json: boolean): Promise<void> {
  const creds = await loadCreds();
  // With no path, push the built deck in ./dist, matching `liebstoeckel build`.
  const file = args.deck ?? defaultDeckHtml();
  if (!file) {
    throw usageError(
      "no deck to push: pass a deck .html, or build one into ./dist first",
      "liebstoeckel build, then liebstoeckel push (or: liebstoeckel push <deck.html>)",
    );
  }
  const path = resolve(file);
  if (!(await Bun.file(path).exists())) throw new CliError(`no such file: ${file}`, { code: "not_found" });
  const src = await import("./source");
  // The deck folder: `--dir`, else for --source the current folder (the sources it
  // uploads), else the folder the built file belongs to (the one above `dist/`).
  const deckDir = resolve(args.dir ?? (args.source ? "." : deckDirFromPath(path)));
  // Which deck: one named on purpose (`--name`, `--new`), else the one the folder is
  // linked to (its package.json, then this machine's sync state), else by the
  // folder's name as a key.
  const link = args.name || args.new ? null : src.resolveDeckLink(deckDir);
  if (!creds?.api) notLoggedIn();
  // A server --api, the committed field or this machine's sync state names is only
  // checked, never followed: the stored sign-in goes to the server it was made for,
  // or nowhere.
  const api = signedInApi(creds, { "--api": args.api, "package.json": link?.field?.server, "sync state": link?.state?.api });
  // The workspace: --org, else the one this machine's sync state recorded, else the default.
  let org = resolveOrg(args, link?.state?.org ?? creds.org);

  // With --source, refuse sources holding credentials before anything is uploaded.
  if (args.source) src.checkSecrets(src.readLocalTree(deckDir));
  const html = await Bun.file(path).text();
  const deckName = args.name ?? deckNameFromPath(path) ?? basename(file).replace(/\.html?$/i, "");
  // Deck key: re-push upserts by it. `--new` forces a fresh deck by
  // uniquifying the key, so the same folder can also start a separate deck.
  const fresh = !!args.new;
  const deckKey = fresh ? `${slugifyKey(deckName)}-${Math.random().toString(36).slice(2, 8)}` : slugifyKey(deckName);
  const deckFrom: DeckFrom | "new" = fresh ? "new" : link ? link.from : "name";

  const headers: Record<string, string> = {
    authorization: `Bearer ${creds.token}`,
    "content-type": "text/html",
  };
  // A linked folder pushes to its deck by id, whatever the folder is called here.
  if (link) headers["x-deck-id"] = link.deckId;
  else headers["x-deck-key"] = deckKey;
  // Title precedence: the server parses the deck's own `<title>`, so we
  // only send a header when the user explicitly overrides it with `--title`. It's
  // URL-encoded because non-Latin1 chars (em-dash, smart quotes, emoji) are illegal
  // in HTTP header values.
  const titleOverride = args.title;
  if (titleOverride) headers["x-deck-title"] = encodeURIComponent(titleOverride);
  if (org) headers["x-org-slug"] = org;
  // Only a new deck takes the folder; the server creates what is missing. The
  // path is URL-encoded like the title, since folder names can be any Unicode.
  const folder = args.folder?.trim() || undefined;
  if (folder) headers["x-deck-folder"] = encodeURIComponent(folder);

  let res = await fetch(`${api}/api/v1/decks`, { method: "POST", headers, body: html });
  if (res.status === 404 && link) {
    // A linked deck this workspace cannot see (nothing was written): unless the
    // workspace is fixed, find the one that holds it by the deck's id, and push there.
    await res.body?.cancel();
    const found = src.orgPinned(args, link) ? null : await src.findDeckOrg({ api, token: creds.token, ...(org ? { org } : {}) }, link.deckId, org);
    if (!found) throw src.deckNotFound(link.deckId, src.orgPinned(args, link) ? (org ?? null) : null);
    org = found;
    headers["x-org-slug"] = org;
    res = await fetch(`${api}/api/v1/decks`, { method: "POST", headers, body: html });
  }
  if (!res.ok) {
    throw await httpFailure(res, "upload failed", `you're not a member of org "${org}"; run \`liebstoeckel orgs\` to see your teams`);
  }
  const { deck, version, isNew, folderIgnored } = (await res.json()) as {
    deck: { id: string; title: string; deckKey?: string | null };
    version: number;
    isNew: boolean;
    folderIgnored?: boolean;
  };
  const what = isNew ? "created" : `updated to v${version}`;
  // In JSON mode the progress lines go to stderr; the one result document is stdout's.
  const say = json ? console.error : console.log;
  const where = isNew && folder ? ` in folder "${folder}"` : "";
  say(`\n✓ pushed "${deck.title}" (${what})${where}${org ? ` in ${org}` : ""}, view it at ${api}\n`);
  if (folder && !isNew) {
    // Moving is explicit, so a re-push never undoes someone else's reorganizing.
    say(`  note: this deck already exists, so --folder was ignored and it stays where it is.`);
    say(`  to move it: liebstoeckel decks move ${deck.deckKey ?? (link ? deck.id : deckKey)} --to ${JSON.stringify(folder)}${org ? ` --org ${org}` : ""}\n`);
  }
  const source = args.source ? await pushSource(deckDir, deck.id, { api, token: creds.token, org }, json) : undefined;
  const ok = source ? source.ok : true;
  if (json) {
    console.log(
      JSON.stringify({
        ok,
        deck: { id: deck.id, title: deck.title },
        version,
        isNew,
        key: deck.deckKey ?? (link ? null : deckKey),
        // Where the deck came from: package.json, the sync state, the folder's name (or --name), or a --new deck.
        deckFrom,
        org: org ?? null,
        api,
        // The folder a new deck was put in; null when none was asked for or it was ignored.
        folder: isNew && folder ? folder : null,
        folderIgnored: !!folder && !isNew && folderIgnored !== false,
        ...(source ? { source } : {}),
      }),
    );
  }
  if (!ok) process.exit(1);
}

type SourcePushResult =
  | {
      ok: true;
      changed: boolean;
      commit?: string;
      reset?: boolean;
      /** What became of the deck id in the folder's package.json. */
      packageJson: DeckFieldWrite;
      warnings?: Array<{ path: string; line: number; kind: string }>;
      skipped?: Array<{ path: string; reason: string }>;
      /** The folder's pictures: sent this time (with the sizes when the deck keeps a smaller copy), and how many it had already. */
      images?: { uploaded: Array<{ path: string; smaller?: { from: number; to: number } }>; unchanged: number };
    }
  | { ok: false; conflicts: { path: string; kind: string }[]; reset?: boolean; packageJson: DeckFieldWrite };

/** `push --source`: link the folder to the deck's live source (first time)
 *  and upload the local files as an import based on the last sync. */
async function pushSource(
  deckDir: string,
  deckId: string,
  cloud: { api: string; token: string; org?: string },
  json: boolean,
): Promise<SourcePushResult> {
  const src = await import("./source");
  const previous = src.readSyncState(deckDir);
  const state =
    previous && previous.deckId === deckId
      ? previous.org || !cloud.org ? previous : { ...previous, org: cloud.org }
      : { deckId, api: cloud.api, org: cloud.org, base: null, committed: null };
  const access = await src.sourceAccess(cloud, deckId, true);
  // The committed link, written before the upload so the deck's own package.json
  // carries it too and every clone of the folder finds the deck.
  const packageJson = src.writeDeckField(deckDir, src.deckFieldFor(deckId, cloud.api));
  const { listDeckSources, describeSkipped } = await import("@liebstoeckel/dev-server/source-files");
  const skipped = listDeckSources(deckDir).skipped;
  const outcome = await src.pushSourceFiles(deckDir, state, access, "Push from the CLI", { progress: (line) => console.error(line) });
  const say = json ? console.error : console.log;
  if (packageJson === "written") say(`  package.json now names the deck (${deckId}); commit it to link every clone of this folder`);
  else if (packageJson === "missing") say("  note: this folder has no package.json, so only this machine knows which deck it follows");
  else if (packageJson === "invalid") say("  note: package.json could not be read as JSON, so the deck id was not written into it");
  if (outcome.reset) {
    say("  note: the deck's history was reset on the server (a history purge or the compaction of old checkpoints);");
    say("  your files were merged against the live files as they are now.");
  }
  const skippedLine = describeSkipped(skipped);
  if (skippedLine) say(`  ${skippedLine}`);
  if (outcome.ok) {
    const kb = (n: number) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
    for (const u of outcome.images?.uploaded ?? []) {
      say(`  ${u.path} (picture)${u.smaller ? `: the deck keeps a smaller copy, ${kb(u.smaller.from)} to ${kb(u.smaller.to)}; your file stays as it is` : ""}`);
    }
    say(outcome.changed ? `✓ sources uploaded (${outcome.commit.slice(0, 8)})` : "✓ sources already up to date, nothing to upload");
    if (outcome.warnings?.length) src.warnSecrets(outcome.warnings);
    return {
      ok: true,
      packageJson,
      changed: outcome.changed,
      ...(outcome.changed ? { commit: outcome.commit } : {}),
      ...(outcome.reset ? { reset: true } : {}),
      ...(outcome.warnings?.length ? { warnings: outcome.warnings.map(({ path, line, kind }) => ({ path, line, kind })) } : {}),
      ...(skipped.length ? { skipped } : {}),
      ...(outcome.images ? { images: outcome.images } : {}),
    };
  }
  console.error(outcome.reset ? "✕ these files differ between your folder and the live deck:" : "✕ the live deck changed the same lines as your local files:");
  for (const c of outcome.conflicts) console.error(`  ${c.path} (${c.kind})`);
  console.error("  run `liebstoeckel pull` to merge, resolve the markers, then push again.");
  return { ok: false, packageJson, conflicts: outcome.conflicts.map((c) => ({ path: c.path, kind: c.kind })), ...(outcome.reset ? { reset: true } : {}) };
}

/** Shared preamble of the source-sync commands: deck folder, state, access. */
async function sourceContext(args: { dir?: string; api?: string; org?: string }) {
  const src = await import("./source");
  const deckDir = resolve(args.dir ?? ".");
  // The deck: package.json's field first, then this machine's sync state.
  const link = src.resolveDeckLink(deckDir);
  if (!link) {
    throw new CliError("this folder is not linked to a cloud deck", {
      code: "not_linked",
      hint: 'run `liebstoeckel push --source` first, or name the deck in package.json: "liebstoeckel": { "deck": "<deck id>" }',
    });
  }
  const signedIn = await src.linkedCloud(args, link);
  if (!signedIn) notLoggedIn();
  // The deck's workspace: --org, else the one this machine's sync state recorded,
  // else found by the deck's id among the user's workspaces.
  const { cloud, access } = await src.linkedAccess(signedIn, link.deckId, src.orgPinned(args, link));
  // A folder only the field links (a fresh clone) has no sync history yet: its first
  // pull or push merges from the checkpoint its files match, else from the start.
  const state = src.linkedState(link, cloud);
  return { src, deckDir, state, access, cloud, link, deckFrom: link.from };
}

const SOURCE_ARGS = {
  dir: { type: "string" as const, description: "deck folder (default: .)", valueHint: "deck" },
  json: JSON_ARG,
  org: CLOUD_ARGS.org,
  api: CLOUD_ARGS.api,
};

export const pullCommand = defineCommand({
  meta: { name: "pull", description: "merge the live cloud deck's source edits into this folder, coming soon" },
  args: SOURCE_ARGS,
  run({ args }) {
    const json = wantsJson(args.json);
    return reporting(json, async () => {
      const { src, deckDir, state, access, cloud, link, deckFrom } = await sourceContext(args);
      // A folder linked before the field existed gets it now; the pull uploads it.
      const packageJson = src.addMissingDeckField(deckDir, link, cloud, access.role);
      if (!json && packageJson === "written") console.log(`package.json now names the deck (${link.deckId}); commit it to link every clone of this folder`);
      const result = await src.pullDeck(deckDir, state, access);
      if (!json && result.reset) {
        console.log("note: the deck's history was reset on the server (a history purge or the compaction of old checkpoints),");
        console.log("so this folder was merged against the live files as they are now: files that differ got conflict markers.");
      }
      if (!json && result.skipped?.length) {
        const { describeSkipped } = await import("@liebstoeckel/dev-server/source-files");
        console.log(describeSkipped(result.skipped));
      }
      if (!json && result.images) {
        for (const p of result.images.written) console.log(`  ${p} (picture)`);
        for (const p of result.images.removed) console.log(`  ${p} (picture removed)`);
        for (const p of result.images.kept) console.log(`  ${p}: kept your own copy; the cloud deck has another picture there`);
      }
      if (json) {
        const { agreed: _agreed, ...shown } = result;
        console.log(JSON.stringify({ ok: result.kind !== "conflict", deckId: link.deckId, deckFrom, ...(packageJson ? { packageJson } : {}), ...shown }));
      } else if (result.kind === "in-sync") {
        console.log("✓ already in sync");
      } else if (result.kind === "conflict") {
        console.error("✕ conflicts; resolve the markers, then run `liebstoeckel pull` or `push --source` again:");
        for (const c of result.conflicts) {
          const hint = c.kind === "delete" ? ": one side deleted it, the edited file was kept; delete it again to remove it" : "";
          console.error(`  ${c.path} (${c.kind})${hint}`);
        }
      } else {
        for (const p of result.written) console.log(`  ${p}`);
        console.log(result.kind === "merged" ? "✓ merged and uploaded" : "✓ pulled");
        if (result.unshared) console.log("  your changes in this folder stay here: sharing them with the live deck needs edit rights");
      }
      if (result.kind === "conflict") process.exit(1);
    });
  },
});

const syncStatusCommand = defineCommand({
  meta: { name: "status", description: "who changed what in the live deck since your last `sync commit`" },
  args: SOURCE_ARGS,
  run({ args }) {
    const json = wantsJson(args.json);
    return reporting(json, async () => {
      const ctx = await sourceContext(args);
      const { src, access, deckFrom } = ctx;
      // A fresh clone whose last commit holds a checkpoint: only what came after it is new.
      const { state } = await src.adoptBase(ctx.deckDir, ctx.state, access);
      const history = await src.fetchHistory(access);
      const since = src.checkpointsBetween(history, state.committed, null);
      const head = since.at(-1)?.commit ?? state.committed;
      let changed: string[] = [];
      if (head && head !== state.committed) {
        const [from, to] = await Promise.all([
          state.committed ? src.fetchFiles(access, state.committed) : Promise.resolve({ commit: null, files: {} as Record<string, string> }),
          src.fetchFiles(access, head),
        ]);
        const paths = new Set([...Object.keys(from.files), ...Object.keys(to.files)]);
        changed = [...paths].filter((p) => from.files[p] !== to.files[p]).sort();
      }
      if (json) {
        console.log(JSON.stringify({ deckId: state.deckId, deckFrom, base: state.base, committed: state.committed, checkpoints: since, changed }));
        return;
      }
      if (since.length === 0) {
        console.log("nothing new since your last `sync commit`");
        return;
      }
      for (const c of since) {
        const who = c.authors.map((a) => a.name).join(", ");
        console.log(`${new Date(c.time).toISOString().slice(0, 16).replace("T", " ")}  ${c.message}  (${who})`);
      }
      if (changed.length > 0) console.log(`\nfiles changed: ${changed.join(", ")}`);
    });
  },
});

const syncCommitCommand = defineCommand({
  meta: { name: "commit", description: "commit this deck folder, crediting the other live editors" },
  args: SOURCE_ARGS,
  run({ args }) {
    const json = wantsJson(args.json);
    return reporting(json, async () => {
      const { src, deckDir, state, access, deckFrom } = await sourceContext(args);
      const result = await src.syncCommit(deckDir, state, access);
      if (json) console.log(JSON.stringify({ deckId: state.deckId, deckFrom, ...result }));
      else console.log(result.committed ? `✓ committed\n\n${result.message}` : "nothing to commit in this folder");
    });
  },
});

export const syncCommand = defineCommand({
  meta: { name: "sync", description: "live source sync: status and attributed commits, coming soon" },
  subCommands: { status: syncStatusCommand, commit: syncCommitCommand },
});

interface OrgList {
  active: { slug: string; name: string; role: string; personal: boolean; plan: string };
  orgs: Array<{ slug: string; name: string; personal: boolean }>;
}

async function fetchOrgs(api: string, token: string): Promise<OrgList> {
  const res = await fetch(`${api}/api/v1/orgs`, { headers: { authorization: `Bearer ${token}` } });
  if (!res.ok) throw await httpFailure(res, "could not list orgs");
  return (await res.json()) as OrgList;
}

/** Auth preamble shared by the org/deck/brand commands: load creds, the API host
 *  (the stored sign-in's; a different `--api` is `server_mismatch`), and bail with the "coming soon" notice if absent. */
export async function requireCreds(apiArg?: string) {
  const creds = await loadCreds();
  if (!creds?.api) notLoggedIn();
  // `--api` only has to agree with the sign-in: the token never goes anywhere else.
  return { creds, api: signedInApi(creds, { "--api": apiArg }) };
}

const orgsUseCommand = defineCommand({
  meta: { name: "use", description: "set the default org for `push`" },
  args: { slug: { type: "positional", required: false, description: "org slug", valueHint: "slug" }, api: CLOUD_ARGS.api },
  run({ args }) {
    return reporting(false, async () => {
      const { creds, api } = await requireCreds(args.api);
      if (!args.slug) throw usageError("no org given: liebstoeckel orgs use <slug>");
      const { orgs } = await fetchOrgs(api, creds.token);
      const match = orgs.find((o) => o.slug === args.slug);
      if (!match) {
        throw new CliError(`no org "${args.slug}"`, { code: "not_found", hint: `you're a member of: ${orgs.map((o) => o.slug).join(", ")}` });
      }
      await saveCreds({ ...creds, org: match.personal ? undefined : match.slug });
      console.log(`\n✓ pushes now go to ${match.name} (${match.slug})\n`);
    });
  },
});

const orgsListCommand = defineCommand({
  meta: { name: "list", description: "list your workspaces" },
  args: { api: CLOUD_ARGS.api, json: JSON_ARG },
  run({ args }) {
    const json = wantsJson(args.json);
    return reporting(json, async () => {
      const { creds, api } = await requireCreds(args.api);
      const { active, orgs } = await fetchOrgs(api, creds.token);
      const def = creds.org;
      if (json) {
        // `default` is the org `push` targets without --org (null = personal).
        console.log(JSON.stringify({ active, orgs, default: def ?? null }));
        return;
      }
      console.log("\n  your workspaces:\n");
      for (const o of orgs) {
        const marker = (def ? o.slug === def : o.personal) ? "→" : " ";
        const tags = o.personal ? "  (personal)" : "";
        console.log(`   ${marker} ${o.slug.padEnd(24)} ${o.name}${tags}`);
      }
      console.log(`\n  plan: ${active.plan}   → = default for \`push\` (change: liebstoeckel orgs use <slug>)\n`);
    });
  },
});

export const orgsCommand = defineCommand({
  meta: { name: "orgs", description: "list your workspaces / set the default org, coming soon" },
  subCommands: { list: orgsListCommand, use: orgsUseCommand },
  default: "list",
});

// ── brand registry: the org is an authenticated registry; brands are
// items pulled into decks as owned source (brands/<name>.ts), baked at build. ──

interface BrandRow {
  name: string;
  isDefault: boolean;
  tokens: Record<string, string>;
}

/** Map a `defineTheme(...)` Theme (or a flat tokens object) → the server's flat
 *  token shape. Used by `brand push`. */
export function themeToTokens(input: unknown): Record<string, unknown> {
  const m = input as {
    colors?: Record<string, string>;
    fonts?: Record<string, string>;
    glow?: { a?: string; b?: string };
    viz?: string[];
  };
  if (!m.colors) return (input ?? {}) as Record<string, unknown>; // already flat
  const c = m.colors, f = m.fonts ?? {}, g = m.glow ?? {};
  return {
    bg: c.bg, surface: c.surface, border: c.border ?? "", text: c.text, muted: c.muted,
    primary: c.primary, accent: c.accent, accent2: c.accent2 ?? "", onPrimary: c.onPrimary,
    fontHeading: f.heading ?? "", fontBody: f.body ?? "", fontMono: f.mono ?? "",
    glowA: g.a ?? "", glowB: g.b ?? "",
    // The viz palette rides along; the server normalizes/bounds it.
    ...(Array.isArray(m.viz) ? { viz: m.viz } : {}),
  };
}

async function brandApi(args: { api?: string; org?: string }): Promise<{ api: string; token: string; org?: string }> {
  const { creds, api } = await requireCreds(args.api);
  return { api, token: creds.token, org: resolveOrg(args, creds.org) };
}

function brandHeaders(token: string, org?: string): Record<string, string> {
  const h: Record<string, string> = { authorization: `Bearer ${token}` };
  if (org) h["x-org-slug"] = org;
  return h;
}

const brandPushCommand = defineCommand({
  meta: { name: "push", description: "push a brand (theme token set) to the org registry" },
  args: {
    file: { type: "positional", required: false, description: "brand .ts or tokens .json", valueHint: "brand.ts|tokens.json" },
    name: { type: "string", description: "brand key (default: the theme name / filename)", valueHint: "key" },
    default: { type: "boolean", description: "mark this the org default brand" },
    org: CLOUD_ARGS.org,
    api: CLOUD_ARGS.api,
  },
  run({ args }) {
    return reporting(false, async () => {
      const { api, token, org } = await brandApi(args);
      const file = args.file;
      if (!file) throw usageError("no brand file given: liebstoeckel brand push <brand.ts|tokens.json> [--name <key>] [--default]");
      const path = resolve(file);
      if (!(await Bun.file(path).exists())) throw new CliError(`no such file: ${file}`, { code: "not_found" });
      let parsed: unknown;
      if (/\.json$/i.test(path)) parsed = await Bun.file(path).json();
      else parsed = (await import(path)).default; // a defineTheme(...) module
      const tokens = themeToTokens(parsed);
      const name =
        args.name ??
        (parsed as { name?: string })?.name ??
        basename(file).replace(/\.(ts|tsx|js|json)$/i, "");
      const res = await fetch(`${api}/api/v1/orgs/brands/${encodeURIComponent(name)}`, {
        method: "PUT",
        headers: { ...brandHeaders(token, org), "content-type": "application/json" },
        body: JSON.stringify({ tokens, default: !!args.default }),
    });
    if (!res.ok) throw await httpFailure(res, "push failed", "forbidden: managing brands needs an admin or owner role on a paid org");
    console.log(`\n✓ pushed brand "${name}"${args.default ? " (default)" : ""}${org ? ` to ${org}` : ""}`);
    // Warn about fonts the catalog can't ship a webfont for; they fall
    // back to system fonts on pull unless the deck supplies its own @font-face.
    const { warnings } = (await res.json().catch(() => ({}))) as {
      warnings?: { field: string; family: string; suggestion?: string }[];
    };
    if (warnings?.length) {
      console.log("⚠ these fonts aren't in the catalog, they'll fall back to system fonts on pull");
      console.log("  unless the deck supplies @font-face:");
      for (const w of warnings) {
        console.log(`    ${w.field}: ${w.family}${w.suggestion ? `   (did you mean "${w.suggestion}"?)` : ""}`);
      }
    }
    console.log();
    });
  },
});

const brandPullCommand = defineCommand({
  meta: { name: "pull", description: "pull a brand into a deck as owned source" },
  args: {
    name: { type: "positional", required: false, description: "brand name (default: the org default)", valueHint: "name" },
    dir: { type: "string", description: "target deck directory (default: cwd)", valueHint: "deck" },
    install: { type: "boolean", default: true, description: "install the brand's catalog fonts", negativeDescription: "do not install fonts" },
    org: CLOUD_ARGS.org,
    api: CLOUD_ARGS.api,
  },
  run({ args }) {
    return reporting(false, async () => {
      const { api, token, org } = await brandApi(args);
      let name = args.name;
      const dir = args.dir ?? ".";
      if (!name) {
        const def = (await fetchBrands(api, token, org)).find((b) => b.isDefault);
        if (!def) throw new CliError("no default brand set", { code: "not_found", hint: "run `liebstoeckel brand list` or pass a name" });
        name = def.name;
      }
      // The brand IS a registry item, resolve it through the @org transport and
      // write it as owned source, exactly like `add @org/<name>`.
      const { httpTransport, resolveScaffold } = await import("./add");
      const transport = httpTransport(`${api}/api/v1/orgs/registry`, brandHeaders(token, org), "@org");
      const plan = await resolveScaffold(transport, [name]);
      const deckDir = resolve(dir);
      for (const f of plan.files) await Bun.write(join(deckDir, f.target), f.content);
      console.log(`\n✓ pulled brand "${name}" → ${plan.files.map((f) => f.target).join(", ")}\n`);
      // The brand's catalog fonts ride along as npm deps; install them so the
      // deck bundles the webfont at build (the brand file `import`s the package).
      const deps = plan.npmDependencies;
      const noInstall = args.install === false;
      if (deps.length && !noInstall) {
        const { $ } = await import("bun");
        console.log(`   installing fonts: ${deps.join(" ")}`);
        // pin the interpreter; --ignore-scripts per the registry trust model
        await $`${bunBin} add --ignore-scripts ${deps}`.cwd(deckDir);
        console.log(`   ✓ fonts installed\n`);
      } else if (deps.length) {
        console.log(`   → install its fonts: liebstoeckel install ${deps.join(" ")}\n`);
      }
      console.log(`   wire it in main.tsx:\n     import ${camel(name)} from "./brands/${name}";`);
      console.log(`     <Present brands={["${name}"]} brandThemes={[${camel(name)}]} … />\n`);
    });
  },
});

const brandListCommand = defineCommand({
  meta: { name: "list", description: "list the org's shared brands" },
  args: { org: CLOUD_ARGS.org, api: CLOUD_ARGS.api, json: JSON_ARG },
  run({ args }) {
    const json = wantsJson(args.json);
    return reporting(json, async () => {
      const { api, token, org } = await brandApi(args);
      const brands = await fetchBrands(api, token, org);
      if (json) {
        console.log(JSON.stringify({ org: org ?? null, brands }));
        return;
      }
      if (!brands.length) {
        console.log(`\n  no brands${org ? ` in ${org}` : ""} yet, push one: liebstoeckel brand push ./brand.ts --default\n`);
        return;
      }
      console.log(`\n  brands${org ? ` in ${org}` : ""}:\n`);
      for (const b of brands) console.log(`   ${b.isDefault ? "→" : " "} ${b.name}`);
      console.log(`\n  → = default (applied by \`liebstoeckel new\`). Pull one: liebstoeckel brand pull <name>\n`);
    });
  },
});

/** `liebstoeckel brand list|push|pull`, share org brands (registry). */
export const brandCommand = defineCommand({
  meta: { name: "brand", description: "share org brands: push/pull theme token sets, coming soon" },
  subCommands: { list: brandListCommand, push: brandPushCommand, pull: brandPullCommand },
  default: "list",
});

async function fetchBrands(api: string, token: string, org?: string): Promise<BrandRow[]> {
  const res = await fetch(`${api}/api/v1/orgs/brands`, { headers: brandHeaders(token, org) });
  if (!res.ok) throw await httpFailure(res, "could not list brands", "the org registry is a paid feature for this workspace");
  return (await res.json() as { brands: BrandRow[] }).brands;
}

const camel = (s: string) => s.replace(/-([a-z0-9])/g, (_, c) => c.toUpperCase());

/** For `liebstoeckel new`: the org default brand's source + name (+ its `@fontsource`
 *  deps, so the scaffolded package.json installs them), or null. Best
 *  effort, never blocks scaffolding if not logged in / no default. */
export async function fetchDefaultBrand(): Promise<{ name: string; source: string; dependencies: string[] } | null> {
  try {
    const creds = await loadCreds();
    if (!creds?.token || !creds.api) return null;
    // Throws for a sign-in that is not https; caught below like any other failure.
    const api = signedInApi(creds);
    const list = await fetch(`${api}/api/v1/orgs/brands`, { headers: brandHeaders(creds.token, creds.org) });
    if (!list.ok) return null;
    const def = ((await list.json()) as { brands: BrandRow[] }).brands.find((b) => b.isDefault);
    if (!def) return null;
    const src = await fetch(`${api}/api/v1/orgs/registry/files/brands/${encodeURIComponent(def.name)}.ts`, {
      headers: brandHeaders(creds.token, creds.org),
    });
    if (!src.ok) return null;
    const source = await src.text();
    return { name: def.name, source, dependencies: fontPackagesFromSource(source) };
  } catch {
    return null;
  }
}

/** The `@fontsource` side-effect imports a pulled brand source declares, which
 *  become the deck's font deps. Inlined here (not imported from a private
 *  package) so the OSS CLI stands alone. */
export function fontPackagesFromSource(source: string): string[] {
  const pkgs = new Set<string>();
  for (const m of source.matchAll(/^import\s+"(@fontsource[^"]+)";/gm)) pkgs.add(m[1]!);
  return [...pkgs].sort();
}
