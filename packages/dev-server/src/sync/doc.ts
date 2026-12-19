// The live document of a deck: its source files as Y.Text under `files`, the
// images it uses under `assets` (one small record per image; the bytes live in
// the sync service's store, by content hash), the server's checkpoint records
// under `checkpoints`, and, on a hosted deck, the server's record of what is
// published under `publish` (a map only the server writes; this package never
// reads it). Browser-safe.

import * as Y from "yjs";
import { textEdits } from "./diff.ts";
import type { FileTree } from "./merge.ts";
import { MAX_FILES, MAX_SOURCE_BYTES, MAX_TOTAL_BYTES, isImagePath, isSyncPath } from "./sources.ts";

export interface Author {
  name: string;
  email: string;
}

/** Appended by the server for every checkpoint it commits. */
export interface CheckpointRecord {
  commit: string;
  parent: string | null;
  time: number;
  /** First is the commit author, the rest are credited as co-authors. */
  authors: Author[];
  message: string;
  /** Why the server wrote it. `compact` and `purge` mark the single commit a
   *  history rewrite left in place of older checkpoints; `restore` brings back the
   *  files of an earlier checkpoint as a new one. */
  kind: "auto" | "save" | "import" | "compact" | "purge" | "restore";
  /** Ids this checkpoint had before the server rewrote the history (newest
   *  last, a few at most), so a local copy whose base is an older id still
   *  finds the same state. */
  was?: string[];
}

export function filesMap(doc: Y.Doc): Y.Map<Y.Text> {
  return doc.getMap<Y.Text>("files");
}

/** One image of a deck, as the live document names it. The source imports it by
 *  its path (`import photo from "../assets/photo.webp"`), like a local file; the
 *  bytes are stored once per deck and content by the sync service. */
export interface AssetRecord {
  /** The content hash of the bytes: sha256, base64url, the first 22 characters. */
  hash: string;
  type: ImageType;
  bytes: number;
  width: number;
  height: number;
  /** Who added it, how, and when (epoch milliseconds). */
  added: { by: string; via: "assistant" | "hand" | "import"; at: number };
}

export type ImageType = "image/webp" | "image/png" | "image/jpeg" | "image/gif";

/** Deck-relative path -> record. */
export type AssetManifest = Record<string, AssetRecord>;

/** Images a deck may hold, and their stored bytes summed. The built single file
 *  carries each image once, as base64 (a third more): 20 MB of images keep it under
 *  the 32 MB a page capture takes. */
export const MAX_IMAGES = 60;
export const MAX_IMAGE_BYTES_TOTAL = 20 * 1024 * 1024;
/** One stored image at most (promotion keeps to it). */
export const MAX_IMAGE_BYTES = 1_500_000;

const IMAGE_TYPES: ReadonlySet<string> = new Set(["image/webp", "image/png", "image/jpeg", "image/gif"]);
export const IMAGE_HASH = /^[A-Za-z0-9_-]{22}$/;

export function assetsMap(doc: Y.Doc): Y.Map<AssetRecord> {
  return doc.getMap<AssetRecord>("assets");
}

/** The deck's images as path -> record (entries that are not records skipped). */
export function readManifest(doc: Y.Doc): AssetManifest {
  const out: AssetManifest = {};
  for (const [path, record] of assetsMap(doc).entries()) if (assetRecordProblem(record) === null) out[path] = record;
  return out;
}

/** Make the document's images equal `manifest`, touching only what differs. */
export function applyManifest(doc: Y.Doc, manifest: AssetManifest, origin?: unknown): void {
  doc.transact(() => {
    const assets = assetsMap(doc);
    for (const path of [...assets.keys()]) if (!(path in manifest)) assets.delete(path);
    for (const [path, record] of Object.entries(manifest)) {
      const now = assets.get(path);
      if (!now || !sameRecord(now, record)) assets.set(path, record);
    }
  }, origin);
}

export function sameRecord(a: AssetRecord, b: AssetRecord): boolean {
  return a.hash === b.hash && a.type === b.type && a.bytes === b.bytes && a.width === b.width && a.height === b.height &&
    a.added?.by === b.added?.by && a.added?.via === b.added?.via && a.added?.at === b.added?.at;
}

/** Why a value is not an image record, or null. */
export function assetRecordProblem(v: unknown): string | null {
  if (!v || typeof v !== "object" || Array.isArray(v)) return "not a record";
  const r = v as Record<string, unknown>;
  if (typeof r.hash !== "string" || !IMAGE_HASH.test(r.hash)) return "a malformed hash";
  if (typeof r.type !== "string" || !IMAGE_TYPES.has(r.type)) return "an unknown type";
  const int = (n: unknown, max: number) => typeof n === "number" && Number.isSafeInteger(n) && n > 0 && n <= max;
  if (!int(r.bytes, MAX_IMAGE_BYTES) || !int(r.width, 100_000) || !int(r.height, 100_000)) return "malformed sizes";
  const a = r.added as Record<string, unknown> | undefined;
  if (!a || typeof a !== "object" || typeof a.by !== "string" || a.by.length > 320 || (a.via !== "assistant" && a.via !== "hand" && a.via !== "import") || typeof a.at !== "number" || !Number.isFinite(a.at)) {
    return "no valid added field";
  }
  const keys = Object.keys(r);
  if (keys.some((k) => !["hash", "type", "bytes", "width", "height", "added"].includes(k))) return "unknown fields";
  return null;
}

/** Why a manifest is not acceptable (a deck's images: paths, records, caps), or
 *  null. `files` are the deck's text paths, which an image may not shadow. */
export function manifestProblem(manifest: Record<string, unknown>, files: Iterable<string> = []): string | null {
  const paths = Object.keys(manifest);
  if (paths.length > MAX_IMAGES) return `too many images (more than ${MAX_IMAGES})`;
  const text = new Set(files);
  let total = 0;
  for (const path of paths) {
    if (!isImagePath(path)) return `not an image path: ${path}`;
    if (text.has(path)) return `an image and a file share a path: ${path}`;
    const problem = assetRecordProblem(manifest[path]);
    if (problem) return `not an image record (${problem}): ${path}`;
    total += (manifest[path] as AssetRecord).bytes;
  }
  if (total > MAX_IMAGE_BYTES_TOTAL) return "the deck's images are too large together";
  return null;
}

export function checkpointList(doc: Y.Doc): Y.Array<CheckpointRecord> {
  return doc.getArray<CheckpointRecord>("checkpoints");
}

export function lastCheckpoint(doc: Y.Doc): CheckpointRecord | null {
  const list = checkpointList(doc);
  return list.length > 0 ? list.get(list.length - 1) : null;
}

/** The checkpoint known as `id`: by its commit, or by an id it had before the
 *  history was rewritten. */
export function findCheckpoint(records: readonly CheckpointRecord[], id: string): CheckpointRecord | null {
  return records.find((r) => r.commit === id) ?? records.find((r) => r.was?.includes(id)) ?? null;
}

/** The current source tree. Entries that are not text are skipped. */
export function readTree(doc: Y.Doc): FileTree {
  const tree: FileTree = {};
  for (const [path, text] of filesMap(doc).entries()) if (text instanceof Y.Text) tree[path] = text.toString();
  return tree;
}

/** Why a live document is not an acceptable deck, or null. Checks what a
 *  participant could put there: unknown top-level types (`publish` is known: the
 *  server writes it and refuses any participant's change to it on its own), file entries that
 *  are not text or not safe source paths, and sizes over the caps (counted in
 *  UTF-16 units, which bounds the bytes closely enough and stays cheap). */
export function docProblem(doc: Y.Doc): string | null {
  for (const name of doc.share.keys()) {
    if (name !== "files" && name !== "checkpoints" && name !== "assets" && name !== "publish") return `unexpected shared type: ${name}`;
  }
  const files = filesMap(doc);
  if (files.size > MAX_FILES) return "too many files";
  let total = 0;
  for (const [path, text] of files.entries()) {
    if (!isSyncPath(path)) return `not a source path: ${path}`;
    if (!(text instanceof Y.Text)) return `not text: ${path}`;
    if (text.length > MAX_SOURCE_BYTES) return `file too large: ${path}`;
    total += text.length;
  }
  if (total > MAX_TOTAL_BYTES) return "deck sources too large";
  if (doc.share.has("assets")) {
    let assets: Y.Map<AssetRecord>;
    try {
      assets = assetsMap(doc);
    } catch {
      return "assets is not a map";
    }
    return manifestProblem(Object.fromEntries(assets.entries()), files.keys());
  }
  return null;
}

/** Replace one file's content by minimal edits (creating the file if needed). */
export function setFile(doc: Y.Doc, path: string, content: string, origin?: unknown): void {
  doc.transact(() => {
    const files = filesMap(doc);
    const existing = files.get(path);
    if (!existing) {
      const text = new Y.Text();
      text.insert(0, content);
      files.set(path, text);
      return;
    }
    applyTextEdits(existing, content);
  }, origin);
}

export function deleteFile(doc: Y.Doc, path: string, origin?: unknown): void {
  doc.transact(() => filesMap(doc).delete(path), origin);
}

/** Make the document's files equal `tree`, touching only what differs. */
export function applyTree(doc: Y.Doc, tree: FileTree, origin?: unknown): void {
  doc.transact(() => {
    const files = filesMap(doc);
    for (const path of [...files.keys()]) if (!(path in tree)) files.delete(path);
    for (const [path, content] of Object.entries(tree)) setFile(doc, path, content, origin);
  }, origin);
}

/** Apply the edits turning the text's content into `next`, back to front so
 *  earlier indices stay valid. */
export function applyTextEdits(text: Y.Text, next: string): void {
  const edits = textEdits(text.toString(), next);
  for (let i = edits.length - 1; i >= 0; i--) {
    const edit = edits[i]!;
    if (edit.remove > 0) text.delete(edit.index, edit.remove);
    if (edit.insert) text.insert(edit.index, edit.insert);
  }
}
