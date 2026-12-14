// The local half of `liebstoeckel dev --live`: keeps a deck folder and the
// deck's live document in step, both ways. Remote edits are written to the
// files (so HMR picks them up); local file changes become minimal text edits.
// Each file remembers the content last agreed between disk and document, so
// the mirror never echoes its own writes and can merge when both sides moved.
// It also remembers what each of its own writes of a remote change replaced on
// disk: a tool that read the file before such a write and saves its old copy
// back (a stale save) is merged against the version it read, so it cannot
// revert remote edits on lines it did not change.
//
// Pictures travel too, when the session hands the mirror a way to move their bytes
// (`images`): a picture added or replaced in the folder is uploaded and named in the
// document; one the document names anew is fetched and written into the folder. They
// do not merge: when both sides changed one, the folder's wins, as typed lines do.

import { mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import * as Y from "yjs";
import { OutsideDeck, deckFilePath, exclusionOf, listDeckSources } from "./source-files.ts";
import {
  type AssetRecord,
  type CheckpointRecord,
  MAX_SOURCE_BYTES,
  type SyncClient,
  assetRecordProblem,
  assetsMap,
  checkpointList,
  deleteFile,
  describeFinding,
  filesMap,
  isImagePath,
  isSyncPath,
  mergeText,
  scanText,
  setFile,
} from "./sync.ts";

/** How far back a stale save is recognized: what the mirror's recent writes of
 *  remote changes replaced, per file. Long enough for a tool that reads, works
 *  for a while and writes the whole file back (an agent, a formatter). */
const HISTORY_VERSIONS = 20;
const HISTORY_MS = 2 * 60_000;

/** Lines in one text and not the other, counted with multiplicity. */
export function lineDistance(a: string, b: string): number {
  const count = new Map<string, number>();
  for (const l of a.split("\n")) count.set(l, (count.get(l) ?? 0) + 1);
  let only = 0;
  for (const l of b.split("\n")) {
    const n = count.get(l) ?? 0;
    if (n > 0) count.set(l, n - 1);
    else only++;
  }
  for (const n of count.values()) only += n;
  return only;
}

/** Origin of the mirror's own document changes. */
const LOCAL = Symbol("live-mirror");
const TOO_LARGE = Symbol("too-large");

/** How the mirror moves a picture's bytes (the document holds only its record). */
export interface MirrorImages {
  /** The hash the deck knows the folder's file by, or null when there is none. */
  localHash(path: string): string | null;
  /** Upload the folder's file: the record to name it by, or why it cannot go up. */
  upload(path: string): Promise<{ ok: true; record: AssetRecord; note?: string } | { ok: false; error: string }>;
  /** Fetch the deck's picture and write it into the folder (checked against `hash`). */
  write(path: string, hash: string): Promise<void>;
  /** Remove the folder's file. */
  remove(path: string): void;
}

export interface LiveMirrorOptions {
  dir: string;
  client: SyncClient;
  /** Without it, pictures stay where they are on each side. */
  images?: MirrorImages;
  pollMs?: number;
  /** One line per remote change or notable event. */
  log?: (line: string) => void;
  onCheckpoint?: (record: CheckpointRecord) => void;
  /** The server rewrote the checkpoint history; `head` is its newest record. */
  onRewrite?: (head: CheckpointRecord) => void;
  /** A file (or picture) changed in the folder and went to the document: what
   *  this folder's worker is on now. */
  onLocalChange?: (path: string) => void;
}

interface Seen {
  mtimeMs: number;
  size: number;
}

/** Deck-relative source paths under `dir` (forward slashes): the source rules,
 *  minus files Git ignores and credential files (see source-files.ts). */
export function listSourcePaths(dir: string): string[] {
  return listDeckSources(dir).paths;
}

export class LiveMirror {
  private readonly agreed = new Map<string, string>();
  /** What the mirror's own writes of remote changes replaced on disk, per file,
   *  newest last: the versions a stale save can be based on. */
  private readonly history = new Map<string, Array<{ content: string; at: number }>>();
  private readonly seen = new Map<string, Seen>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private lastLog = new Map<string, number>();
  private readonly warned = new Set<string>();
  private readonly doc;
  /** Per picture path: the hash disk and document last agreed on. */
  private readonly imageAgreed = new Map<string, string>();
  private readonly imageSeen = new Map<string, Seen>();
  /** Picture work runs one at a time (uploads wait out the service's limit). */
  private imageWork: Promise<void> = Promise.resolve();
  private readonly imageQueued = new Set<string>();
  private stopped = false;

  constructor(private readonly opts: LiveMirrorOptions) {
    this.doc = opts.client.doc;
  }

  /** Start mirroring. `agreed` is the content folder and deck last agreed on: the
   *  tree the CLI's catch-up pull ended with. The document may have moved since (a
   *  collaborator typing while the folder installed and connected); measured against
   *  the pull's tree, that reads as a change of the document and is merged in, never
   *  reverted. Without it, the document as it is now counts as agreed. */
  start(agreed?: { files: Record<string, string>; images?: Record<string, string> }): void {
    const files = filesMap(this.doc);
    if (agreed) for (const [path, text] of Object.entries(agreed.files)) this.agreed.set(path, text);
    else for (const [path, text] of files.entries()) this.agreed.set(path, text.toString());
    for (const path of new Set([...listSourcePaths(this.opts.dir), ...files.keys(), ...this.agreed.keys()])) this.sync(path, false);

    files.observeDeep((events, txn) => {
      if (txn.origin === LOCAL) return;
      const paths = new Set<string>();
      for (const event of events) {
        if (event instanceof Y.YMapEvent) for (const key of event.keysChanged) paths.add(key);
        else {
          const path = pathOf(files, event.target);
          if (path) paths.add(path);
        }
      }
      for (const path of paths) this.sync(path, true);
    });
    if (this.opts.images) {
      const assets = assetsMap(this.doc);
      if (agreed?.images) for (const [path, hash] of Object.entries(agreed.images)) this.imageAgreed.set(path, hash);
      else for (const [path, record] of assets.entries()) if (assetRecordProblem(record) === null) this.imageAgreed.set(path, record.hash);
      for (const path of new Set([...listDeckSources(this.opts.dir).images, ...assets.keys(), ...this.imageAgreed.keys()])) this.queueImage(path);
      assets.observe((event, txn) => {
        if (txn.origin === LOCAL) return;
        for (const path of event.keysChanged) this.queueImage(path, true);
      });
    }
    checkpointList(this.doc).observe((event) => {
      const added: CheckpointRecord[] = [];
      for (const item of event.changes.added) added.push(...(item.content.getContent() as CheckpointRecord[]));
      // Records removed: the server rewrote the history (a purge, a compaction, a
      // name replaced) and replaced the list. Only its newest record matters.
      if (event.changes.deleted.size > 0) {
        const last = added.at(-1);
        if (last) (this.opts.onRewrite ?? this.opts.onCheckpoint)?.(last);
        return;
      }
      for (const record of added) this.opts.onCheckpoint?.(record);
    });
    this.timer = setInterval(() => this.poll(), this.opts.pollMs ?? 300);
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** Resolves once the picture work queued so far is done (for tests and shutdown). */
  async settled(): Promise<void> {
    let last: Promise<void> | null = null;
    while (last !== this.imageWork) {
      last = this.imageWork;
      await last;
    }
  }

  /** Look for local changes: stat every source file, read the ones that moved. */
  poll(): void {
    const listing = listDeckSources(this.opts.dir);
    if (this.opts.images) this.pollImages(listing.images);
    const onDisk = new Set(listing.paths);
    for (const path of onDisk) {
      let st: Seen;
      try {
        const s = statSync(join(this.opts.dir, path));
        st = { mtimeMs: s.mtimeMs, size: s.size };
      } catch {
        continue;
      }
      const prev = this.seen.get(path);
      if (prev && prev.mtimeMs === st.mtimeMs && prev.size === st.size) continue;
      this.seen.set(path, st);
      this.sync(path, false);
    }
    for (const path of this.agreed.keys()) {
      if (!onDisk.has(path)) {
        this.seen.delete(path);
        this.sync(path, false);
      }
    }
  }

  /** File content, undefined when absent, or TOO_LARGE for a file over the
   *  cap, which is left alone rather than read as a deletion. */
  private readDisk(abs: string): string | undefined | typeof TOO_LARGE {
    try {
      if (statSync(abs).size > MAX_SOURCE_BYTES) return TOO_LARGE;
      return readFileSync(abs, "utf8");
    } catch {
      return undefined;
    }
  }

  /** Write remote content to disk; `replaced` is what was there, which a tool
   *  may still hold as its stale copy. */
  private writeDisk(path: string, abs: string, content: string | undefined, replaced: string | undefined): void {
    if (replaced !== undefined) {
      const now = Date.now();
      const versions = (this.history.get(path) ?? []).filter((v) => now - v.at < HISTORY_MS);
      versions.push({ content: replaced, at: now });
      this.history.set(path, versions.slice(-HISTORY_VERSIONS));
    }
    if (content === undefined) {
      rmSync(abs, { force: true });
      this.seen.delete(path);
      return;
    }
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, content);
    const s = statSync(abs);
    this.seen.set(path, { mtimeMs: s.mtimeMs, size: s.size });
  }

  private writeDoc(path: string, content: string | undefined): void {
    if (content === undefined) deleteFile(this.doc, path, LOCAL);
    else setFile(this.doc, path, content, LOCAL);
  }

  /** Reconcile one file, logging instead of crashing on a filesystem error
   *  (a remote path that collides with a local file, a permission problem). */
  private sync(path: string, remote: boolean): void {
    try {
      this.reconcile(path, remote);
    } catch (err) {
      this.opts.log?.(`${path}: not synced (${err instanceof Error ? err.message : String(err)})`);
    }
  }

  /** Reconcile one file between disk, document and the last agreed content. */
  private reconcile(path: string, remote: boolean): void {
    if (!isSyncPath(path)) return;
    const abs = this.onDisk(path, false);
    if (abs === null) return;
    // A file this folder does not sync (ignored by Git, or a credentials file) is
    // not the mirror's: it neither writes the live version nor deletes it.
    const excluded = exclusionOf(this.opts.dir, path);
    if (excluded) {
      this.warnOnce(`${path}:excluded`, `${path}: not synced (${excluded === "gitignore" ? "ignored by .gitignore" : "looks like a credentials file"})`);
      return;
    }
    const disk = this.readDisk(abs);
    if (disk === TOO_LARGE) {
      this.warnOnce(`${path}:large`, `${path}: over ${MAX_SOURCE_BYTES / 1024} KB, not synced`);
      return;
    }
    // A file holding what looks like a credential is held back both ways until
    // it is fixed: never sent, and never overwritten with the live version.
    const secret = disk === undefined ? undefined : scanText(path, disk).find((f) => f.strength === "block");
    if (secret) {
      this.warnOnce(
        `${path}:secret:${secret.line}:${secret.kind}`,
        `${describeFinding(secret)}; not synced. Remove it (use an environment variable) or add the file to .gitignore.`,
      );
      return;
    }
    const live = filesMap(this.doc).get(path)?.toString();
    const agreed = this.agreed.get(path);
    if (disk === live) {
      this.remember(path, disk);
      return;
    }
    if (disk === agreed) {
      // Only the document moved: take it.
      this.writeDisk(path, abs, live, disk);
      this.remember(path, live);
      if (remote) this.announce(path, live === undefined ? "deleted" : "changed");
      return;
    }
    // The file moved. If it is closer to a version agreed before the current one,
    // it was written from a stale read: merge against what the writer read, so
    // only the lines it changed count as local changes.
    const base = disk !== undefined && live !== undefined && agreed !== undefined ? this.staleBase(path, disk, agreed) : null;
    if (base !== null) {
      this.opts.onLocalChange?.(path);
      const m = mergeText(base, disk!, live!, { preferOurs: true });
      const merged = m.ok ? m.text : disk!;
      if (merged !== disk) this.writeDisk(path, abs, merged, disk);
      if (merged !== live) this.writeDoc(path, merged);
      this.remember(path, merged);
      this.opts.log?.(`${path}: kept remote lines over a stale save`);
      return;
    }
    // The file moved: the folder's worker is on it (when only the document moved,
    // the change was someone else's and returned above).
    this.opts.onLocalChange?.(path);
    if (live === agreed) {
      // Only the file moved: send it.
      this.writeDoc(path, disk);
      this.remember(path, disk);
      return;
    }
    // Both moved since they last agreed: merge, and let the local side win
    // where the same lines changed (the developer typed it last).
    let merged: string | undefined;
    if (disk !== undefined && live !== undefined) {
      // Where both changed the same lines the local side wins; every other
      // remote change is kept.
      const m = mergeText(agreed ?? "", disk, live, { preferOurs: true });
      merged = m.ok ? m.text : disk;
    } else {
      merged = disk ?? live;
    }
    if (merged !== disk) this.writeDisk(path, abs, merged, disk);
    if (merged !== live) this.writeDoc(path, merged);
    this.remember(path, merged);
    if (remote) this.announce(path, "merged");
  }

  /** Pictures whose file moved since the last look, and agreed ones now gone. */
  private pollImages(paths: string[]): void {
    const onDisk = new Set(paths);
    for (const path of paths) {
      let st: Seen;
      try {
        const s = statSync(join(this.opts.dir, path));
        st = { mtimeMs: s.mtimeMs, size: s.size };
      } catch {
        continue;
      }
      const prev = this.imageSeen.get(path);
      if (prev && prev.mtimeMs === st.mtimeMs && prev.size === st.size) continue;
      this.imageSeen.set(path, st);
      if (prev || !this.imageAgreed.has(path) || this.opts.images!.localHash(path) !== this.imageAgreed.get(path)) this.queueImage(path);
    }
    for (const path of this.imageAgreed.keys()) {
      if (!onDisk.has(path)) {
        this.imageSeen.delete(path);
        this.queueImage(path);
      }
    }
  }

  private queueImage(path: string, remote = false): void {
    if (this.imageQueued.has(path)) return;
    this.imageQueued.add(path);
    this.imageWork = this.imageWork.then(async () => {
      this.imageQueued.delete(path);
      if (this.stopped) return;
      try {
        await this.reconcileImage(path, remote);
      } catch (err) {
        this.opts.log?.(`${path}: not synced (${err instanceof Error ? err.message : String(err)})`);
      }
    });
  }

  /** Reconcile one picture between disk, document and the hash last agreed. */
  private async reconcileImage(path: string, remote: boolean): Promise<void> {
    const images = this.opts.images!;
    if (!isImagePath(path)) return;
    if (this.onDisk(path, true) === null) return;
    const excluded = exclusionOf(this.opts.dir, path);
    if (excluded) {
      this.warnOnce(`${path}:excluded`, `${path}: not synced (${excluded === "gitignore" ? "ignored by .gitignore" : "looks like a credentials file"})`);
      return;
    }
    const assets = assetsMap(this.doc);
    const recordOf = () => {
      const r = assets.get(path);
      return r && assetRecordProblem(r) === null ? r : undefined;
    };
    const disk = images.localHash(path) ?? undefined;
    const live = recordOf()?.hash;
    const agreed = this.imageAgreed.get(path);
    const agree = (hash: string | undefined) => (hash === undefined ? this.imageAgreed.delete(path) : this.imageAgreed.set(path, hash));
    if (disk === live) {
      agree(live);
      return;
    }
    // Only the document moved, or the folder deleted a picture the document changed
    // meanwhile (the change wins over the delete): take the document's.
    if (disk === agreed || (disk === undefined && live !== agreed)) {
      if (live === undefined) images.remove(path);
      else await images.write(path, live);
      this.noteImageWrite(path);
      agree(live);
      this.opts.log?.(`${path} (picture) ${live === undefined ? "deleted" : "changed"}${remote ? " remotely" : ""}`);
      return;
    }
    if (disk === undefined) {
      // Deleted in the folder, unchanged in the document: delete it there too.
      this.doc.transact(() => assets.delete(path), LOCAL);
      agree(undefined);
      return;
    }
    const up = await images.upload(path);
    if (!up.ok) {
      this.warnOnce(`${path}:refused:${disk}`, `${path}: not synced (${up.error})`);
      return;
    }
    // The folder's picture wins over a document change made meanwhile, as typed lines do.
    this.doc.transact(() => assets.set(path, up.record), LOCAL);
    this.opts.onLocalChange?.(path);
    agree(up.record.hash);
    this.opts.log?.(`${path} (picture) sent${up.note ? `: ${up.note}` : ""}`);
  }

  private noteImageWrite(path: string): void {
    try {
      const s = statSync(join(this.opts.dir, path));
      this.imageSeen.set(path, { mtimeMs: s.mtimeMs, size: s.size });
    } catch {
      this.imageSeen.delete(path);
    }
  }

  /** Where a synced path is on disk, or null (with a notice, once) when a symlink is
   *  on the way: a linked folder or file can lead anywhere, so the mirror never
   *  reads, writes or deletes behind one, whatever the document names. */
  private onDisk(path: string, image: boolean): string | null {
    try {
      return deckFilePath(this.opts.dir, path, image);
    } catch (err) {
      if (!(err instanceof OutsideDeck)) throw err;
      this.warnOnce(`${path}:link`, `${path}${image ? " (picture)" : ""}: not synced (the path goes through a symlink, which can lead outside the deck)`);
      return null;
    }
  }

  /** Log a line once per key (a path and what is wrong with it). */
  private warnOnce(key: string, line: string): void {
    if (this.warned.has(key)) return;
    this.warned.add(key);
    this.opts.log?.(line);
  }

  private remember(path: string, content: string | undefined): void {
    if (content === undefined) this.agreed.delete(path);
    else this.agreed.set(path, content);
  }

  /** The version a stale save was based on: one the mirror recently replaced on disk
   *  with a remote change, when `disk` is strictly closer to it than to the current
   *  agreed content; null for a save from a fresh read (including undoing one's own
   *  edit, which never passed through the mirror's writes). */
  private staleBase(path: string, disk: string, agreed: string): string | null {
    const now = Date.now();
    let best: string | null = null;
    let bestDistance = lineDistance(disk, agreed);
    for (const v of this.history.get(path) ?? []) {
      if (now - v.at >= HISTORY_MS) continue;
      const d = lineDistance(disk, v.content);
      if (d < bestDistance) {
        best = v.content;
        bestDistance = d;
      }
    }
    return best;
  }

  /** Name who is editing the file (from awareness), at most every 2 s per file. */
  private announce(path: string, what: string): void {
    const now = Date.now();
    if (now - (this.lastLog.get(path) ?? 0) < 2_000) return;
    this.lastLog.set(path, now);
    const names = new Set<string>();
    const self = this.opts.client.awareness.clientID;
    for (const [id, state] of this.opts.client.awareness.getStates()) {
      const s = state as { user?: { name?: string }; file?: string };
      if (id !== self && s.file === path && s.user?.name) names.add(s.user.name);
    }
    const who = names.size > 0 ? ` by ${[...names].join(", ")}` : " remotely";
    this.opts.log?.(`${path} ${what}${who}`);
  }
}

/** The path under which `target` (a Y.Text) is stored in the files map. */
function pathOf(files: ReturnType<typeof filesMap>, target: unknown): string | null {
  for (const [path, text] of files.entries()) if (text === target) return path;
  return null;
}
