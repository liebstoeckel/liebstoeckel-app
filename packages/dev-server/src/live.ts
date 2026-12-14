// `liebstoeckel dev --live`: catch up with the deck's live document, then keep
// the folder and the document mirrored while the dev server runs.

import { realpathSync } from "node:fs";
import { basename } from "node:path";
import { LiveMirror, type MirrorImages } from "./live-mirror.ts";
import { FolderPresence, type FolderRunner } from "./live-presence.ts";
import { folderSlideMap } from "./slides.ts";
import { type AssetRecord, SyncClient, folderLabel, slidesOfFiles } from "./sync.ts";

export interface LiveSession {
  stop(): void;
}

export class LiveStartError extends Error {}

async function gitUserName(dir: string): Promise<string | null> {
  try {
    const proc = Bun.spawn(["git", "-C", dir, "config", "user.name"], { stdout: "pipe", stderr: "ignore" });
    const name = (await new Response(proc.stdout).text()).trim();
    return (await proc.exited) === 0 && name ? name : null;
  } catch {
    return null;
  }
}

export interface LiveOptions {
  /** Who runs this session, as the CLI detected it (a person when not given). */
  runner?: FolderRunner;
  /** The deck's workspace (`--org`). Without it: the one this machine's sync state
   *  recorded, else the one of the user's workspaces that holds the deck. */
  org?: string;
}

/** The folder's name as others see it: its own name only, never the path. */
function labelOf(deckDir: string): string {
  try {
    return folderLabel(basename(realpathSync(deckDir)));
  } catch {
    return folderLabel(basename(deckDir));
  }
}

export async function startLive(deckDir: string, log: (line: string) => void, opts: LiveOptions = {}): Promise<LiveSession> {
  const src = await import("@liebstoeckel/cli/source");
  // The deck: package.json's field first, then this machine's sync state.
  // A refusal from the CLI's checks (a deck mismatch, a server the sign-in is not for)
  // keeps its sentence and its hint.
  const startError = (err: unknown) => {
    const hint = (err as { hint?: string }).hint;
    return new LiveStartError(`${err instanceof Error ? err.message : String(err)}${hint ? `; ${hint}` : ""}`);
  };
  const orgArgs = opts.org ? { org: opts.org } : {};
  let link: ReturnType<typeof src.resolveDeckLink>;
  let cloud: Awaited<ReturnType<typeof src.linkedCloud>>;
  try {
    link = src.resolveDeckLink(deckDir);
    if (!link) {
      throw new LiveStartError('this folder is not linked to a cloud deck; run `liebstoeckel push --source` first, or name the deck in package.json: "liebstoeckel": { "deck": "<deck id>" }');
    }
    cloud = await src.linkedCloud(orgArgs, link);
  } catch (err) {
    throw err instanceof LiveStartError ? err : startError(err);
  }
  if (!cloud) throw new LiveStartError("not logged in; run `liebstoeckel login`");
  // The deck's workspace: --org, else the sync state's, else found by the deck's id.
  let access: Awaited<ReturnType<typeof src.sourceAccess>>;
  try {
    ({ cloud, access } = await src.linkedAccess(cloud, link.deckId, src.orgPinned(orgArgs, link)));
  } catch (err) {
    throw startError(err);
  }
  // A folder only the field links (a fresh clone) starts with no sync history: the
  // first pull merges from the checkpoint its files match, else from the start.
  const state = src.linkedState(link, cloud);
  if (src.addMissingDeckField(deckDir, link, cloud, access.role) === "written") {
    log(`package.json now names the deck (${link.deckId}); commit it to link every clone of this folder`);
  }

  const pulled = await src.pullDeck(deckDir, state, access);
  if (pulled.kind === "conflict") {
    const files = pulled.conflicts.map((c) => `  ${c.path} (${c.kind})`).join("\n");
    throw new LiveStartError(`your files and the live deck conflict; resolve the markers, then start again:\n${files}`);
  }
  if (pulled.reset) log("the deck's history was reset on the server (a history purge or the compaction of old checkpoints); merged against the live files as they are now");
  if (pulled.kind !== "in-sync") log(`caught up with the live deck (${pulled.written.length} file(s) updated locally)`);
  if (pulled.unshared) log("your changes in this folder stay here: sharing them with the live deck needs edit rights");
  const { describeSkipped } = await import("./source-files.ts");
  const skipped = describeSkipped(pulled.skipped ?? []);
  if (skipped) log(skipped);
  if (access.role === "read") {
    log(
      access.readOnly
        ? `read-only: ${access.readOnly.error} Until then, live edits reach your files, but yours are not shared.`
        : "read-only access: live edits reach your files, but yours are not shared; editing the deck needs edit rights",
    );
  }

  // Who this folder's worker is: the signed-in user as the server's hello names
  // them (the server stamps that id on our presence), the git user only when the
  // hello has no name. Never the email: every member of the deck sees presence.
  let named: { id?: string; name: string } | null = null;
  let presence: FolderPresence | null = null;
  const fallbackName = (await gitUserName(deckDir)) ?? "developer";
  const nameFrom = (user: { id?: string; name: string }) => ({ ...(user.id ? { id: user.id } : {}), name: user.name.trim() || fallbackName });

  const client = new SyncClient({
    url: async ({ renewGrant }) => {
      // Grants are short-lived; fetch a fresh one when reconnecting late, or when
      // the server refused the last one (whatever this machine's clock says).
      if (renewGrant || access.expiresAt - Date.now() < 60_000) access = await src.sourceAccess(cloud, state.deckId, false);
      return `${access.wsUrl}?t=${encodeURIComponent(access.grant)}`;
    },
    onNotice: (n) => {
      if (n.type === "hello") {
        const next = nameFrom(n.user);
        if (named?.id !== next.id || named?.name !== next.name) {
          named = next;
          presence?.setUser(next);
        }
      }
      if (n.type === "error" || n.type === "removed") log(`live: ${n.message}`);
    },
    onStatus: (status) => {
      if (status === "closed") log("live: disconnected, reconnecting");
    },
    onFatal: (message) =>
      log(/deleted/i.test(message) ? `live: stopped. ${message}` : `live: stopped. ${message} Run \`liebstoeckel update\`.`),
  });
  const timeout = new Promise<never>((_, reject) =>
    setTimeout(() => reject(new LiveStartError("could not reach the live deck")), 15_000),
  );
  try {
    await Promise.race([client.ready, timeout]);
  } catch (err) {
    client.close();
    throw err;
  }
  presence = new FolderPresence({
    awareness: client.awareness,
    label: labelOf(deckDir),
    runner: opts.runner ?? { agent: false },
    slidesOf: (paths) => slidesOfFiles(folderSlideMap(deckDir), paths),
  });
  presence.setUser(named ?? { name: fallbackName });

  // The folder's pictures: uploaded as files of the deck (kept as they are when clean,
  // else a cleaned copy whose hash the sync state remembers), and written when they arrive.
  const fresh = async () => {
    if (access.expiresAt - Date.now() < 60_000) access = await src.sourceAccess(cloud, state.deckId, false);
    return access;
  };
  const images: MirrorImages = {
    localHash: (path) => src.localImageHash(deckDir, path, src.readSyncState(deckDir)?.promoted),
    async upload(path) {
      if (access.role === "read") return { ok: false, error: "read-only access: your pictures are not shared" };
      const { readFileSync } = await import("node:fs");
      const { deckFilePath } = await import("./source-files.ts");
      // Never through a symlink: the bytes behind one may be outside the deck.
      const bytes = new Uint8Array(readFileSync(deckFilePath(deckDir, path, true)));
      const problem = await src.imageFileProblem(path, bytes);
      if (problem) return { ok: false, error: problem.error };
      const up = await src.uploadImage(await fresh(), bytes, (s) => log(`${path}: the upload limit is reached; waiting ${s} s`));
      if (!up.ok) return { ok: false, error: up.error };
      const own = src.imageHash(bytes);
      if (up.hash !== own) {
        const current = src.readSyncState(deckDir);
        if (current) src.writeSyncState(deckDir, { ...current, promoted: { ...(current.promoted ?? {}), [own]: up.hash } });
      }
      const type = up.type as AssetRecord["type"];
      return {
        ok: true,
        record: { hash: up.hash, type, bytes: up.bytes, width: up.width, height: up.height, added: { by: up.by ?? "", via: "import", at: Date.now() } },
        ...(up.kept ? {} : { note: `the deck keeps a cleaned copy (${Math.round(bytes.length / 1024)} KB to ${Math.round(up.bytes / 1024)} KB); your file stays as it is` }),
      };
    },
    async write(path, hash) {
      src.writeDeckImage(deckDir, path, await src.fetchImage(await fresh(), hash), hash);
    },
    remove: (path) => src.removeDeckImage(deckDir, path),
  };

  const mirror = new LiveMirror({
    dir: deckDir,
    client,
    images,
    log,
    onCheckpoint: (record) => {
      // The folder mirrors the document, so a checkpoint is a valid merge base.
      const current = src.readSyncState(deckDir);
      if (current) src.writeSyncState(deckDir, { ...current, base: record.commit, pending: null });
      const who = record.authors.map((a) => a.name).join(", ");
      log(`checkpoint ${record.commit.slice(0, 8)}: ${record.message} (${who})`);
    },
    onLocalChange: (path) => presence?.changed(path),
    onRewrite: (head) => {
      const current = src.readSyncState(deckDir);
      if (current) src.writeSyncState(deckDir, { ...current, base: head.commit, pending: null });
      log(`the deck's checkpoint history was rewritten on the server (${head.kind === "purge" ? "history purged" : "older checkpoints compacted or a name replaced"}); now at ${head.commit.slice(0, 8)}`);
    },
  });
  // From the tree the pull ended with: what the deck gained since (a collaborator
  // typing while this folder connected) is merged into the files, not reverted.
  mirror.start(pulled.agreed);
  return {
    stop() {
      presence?.stop();
      mirror.stop();
      client.close();
    },
  };
}
