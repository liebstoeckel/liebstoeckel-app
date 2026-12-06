// Who works on a deck: the shape each participant puts into the live document's
// awareness, and how a page reads all of them back as workers. A worker is a
// person, someone's hosted assistant or someone's local agent (Claude Code and
// others); it works in the dashboard or in a folder on someone's machine, and
// may be on some slides.
//
// Browser-safe (no node:*, no process.env): the dashboard, the CLI's live mirror
// and the sync service share it. The sync service checks every client's state
// with `checkClientPresence` before it relays it, so the user id a page reads is
// the one the server signed, and only the server's own state may name hosted
// assistants. Names stay as the clients set them (capped).
//
// What travels:
// - a client: `{ user: { id, name, color?, colorLight? }, file?, worker: WorkerField }`;
// - the sync service: `{ assistants: AssistantEntry[] }`, one entry per running turn.
// Older clients send no `worker`: a page without a `kind` is a person in the
// dashboard, the CLI's earlier `kind: "cli"` a person in a folder of no name.

export type WorkerKind = "person" | "assistant" | "agent";
export type WorkerWhere = "dashboard" | "folder";

/** What a client puts under `worker` in its awareness state. */
export interface WorkerField {
  /** A person, or a local agent working for one ("assistant" is the server's). */
  kind: "person" | "agent";
  /** The agent's display name (`Claude Code`), for kind agent. */
  agent?: string;
  where: WorkerWhere;
  /** For a folder: its name only, never a path or a host name. */
  label?: string;
  /** 0-based slides being worked on now. */
  slides?: number[];
}

/** One hosted assistant running a turn, as the sync service announces it. */
export interface AssistantEntry {
  userId: string;
  /** The name of the person whose assistant it is. */
  name: string;
  slides: number[];
}

/** The `user` field of a client's state. `id` is the one the server checked. */
export interface PresenceUser {
  id?: string;
  name?: string;
  color?: string;
  colorLight?: string;
}

export interface Worker {
  /** Stable while the worker stays: one per user, kind, agent and place. */
  key: string;
  /** The user the server checked, or null for an old client the server did not stamp. */
  userId: string | null;
  /** The person's plain name ("Leon"); see {@link workerTitle} for "Leon's Claude Code". */
  name: string;
  kind: WorkerKind;
  agent: string | null;
  where: WorkerWhere;
  /** The folder's name, when the worker says it. */
  label: string | null;
  /** 0-based, ascending; empty when not on a slide now. */
  slides: number[];
  /** The file open in the dashboard's Code tab, if any. */
  file: string | null;
  color: string | null;
  /** Awareness client ids behind this worker (several tabs are one worker). */
  clients: number[];
  /** This page's own user (any of its workers), or this page itself. */
  self: boolean;
}

/** Workers of one user: what a face in the header stands for. */
export interface WorkerGroup {
  userId: string | null;
  name: string;
  color: string | null;
  self: boolean;
  workers: Worker[];
}

export const MAX_WORKER_NAME = 80;
export const MAX_FOLDER_LABEL = 60;
const MAX_AGENT = 64;
const MAX_SLIDES = 20;
const MAX_SLIDE = 10_000;
const MAX_ASSISTANTS = 20;

const str = (v: unknown, max: number): string | null => {
  if (typeof v !== "string") return null;
  const t = v.trim().slice(0, max).trim();
  return t ? t : null;
};

/** A folder's name as the others see it: the last part only, capped. */
export function folderLabel(name: string): string {
  const last = name.split(/[\\/]/).filter(Boolean).pop() ?? "";
  return last.slice(0, MAX_FOLDER_LABEL);
}

/** Slide indices as they may travel: whole numbers in range, unique, ascending, capped. */
export function cleanSlides(v: unknown): number[] {
  if (!Array.isArray(v)) return [];
  const out = new Set<number>();
  for (const n of v) if (Number.isInteger(n) && n >= 0 && n < MAX_SLIDE) out.add(n);
  return [...out].sort((a, b) => a - b).slice(0, MAX_SLIDES);
}

/** "Leon", "Leon's assistant", "Leon's Claude Code". */
export function workerTitle(w: Pick<Worker, "name" | "kind" | "agent">): string {
  if (w.kind === "person") return w.name;
  const whose = /s$/i.test(w.name) ? `${w.name}'` : `${w.name}'s`;
  return `${whose} ${w.kind === "assistant" ? "assistant" : (w.agent ?? "agent")}`;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

interface Raw {
  client: number;
  userId: string | null;
  name: string;
  kind: WorkerKind;
  agent: string | null;
  where: WorkerWhere;
  label: string | null;
  slides: number[];
  file: string | null;
  color: string | null;
  updated: number;
}

/** The workers one awareness state stands for (a client: one; the server: its assistants). */
function readState(client: number, state: unknown, updated: number): Raw[] {
  if (!isRecord(state)) return [];
  if (Array.isArray(state.assistants)) {
    return state.assistants.slice(0, MAX_ASSISTANTS).flatMap((a): Raw[] => {
      if (!isRecord(a)) return [];
      const userId = str(a.userId, 200);
      if (!userId) return [];
      return [{ client, userId, name: str(a.name, MAX_WORKER_NAME) ?? "Someone", kind: "assistant", agent: null, where: "dashboard", label: null, slides: cleanSlides(a.slides), file: null, color: null, updated }];
    });
  }
  const user = isRecord(state.user) ? (state.user as PresenceUser) : null;
  const name = str(user?.name, MAX_WORKER_NAME);
  if (!user || !name) return [];
  const w = isRecord(state.worker) ? state.worker : null;
  let kind: WorkerKind = "person";
  let where: WorkerWhere = "dashboard";
  let agent: string | null = null;
  let label: string | null = null;
  let slides: number[] = [];
  if (w) {
    // A client never speaks for a hosted assistant (the server drops such states);
    // anything else unknown reads as a person.
    if (w.kind === "agent") {
      kind = "agent";
      agent = str(w.agent, MAX_AGENT) ?? "Agent";
    }
    where = w.where === "folder" ? "folder" : "dashboard";
    label = where === "folder" ? str(typeof w.label === "string" ? folderLabel(w.label) : null, MAX_FOLDER_LABEL) : null;
    slides = cleanSlides(w.slides);
  } else if (state.kind === "cli") {
    // `dev --live` before workers: a person, in a folder it did not name.
    where = "folder";
  }
  return [
    {
      client,
      userId: str(user.id, 200),
      name,
      kind,
      agent,
      where,
      label,
      slides,
      file: where === "dashboard" ? str(state.file, 500) : null,
      color: str(user.color, 40),
      updated,
    },
  ];
}

function keyOf(r: Pick<Raw, "userId" | "name" | "kind" | "agent" | "where" | "label">): string {
  const who = r.userId ? `u:${r.userId}` : `n:${r.name}`;
  if (r.kind === "assistant") return `${who}|assistant`;
  if (r.kind === "agent") return `${who}|agent:${r.agent}|${r.where}:${r.label ?? ""}`;
  return `${who}|person|${r.where}:${r.label ?? ""}`;
}

export interface ParseOptions {
  /** This page's own awareness client id. */
  selfClient?: number;
  /** This page's own user id (from the server's hello). */
  selfUserId?: string | null;
  /** When a client's state last changed (awareness meta `lastUpdated`): the newest
   *  of a worker's clients says its slide and file. */
  updated?: (client: number) => number | undefined;
}

const KIND_ORDER: Record<WorkerKind, number> = { person: 0, agent: 1, assistant: 2 };

/** Every worker on the deck, once each: tabs and windows of one person in the
 *  dashboard are one worker; a person in the dashboard and the same person's
 *  folder or agent are different workers of one user (see {@link groupWorkers}). */
export function parseWorkers(states: Map<number, unknown>, opts: ParseOptions = {}): Worker[] {
  const byKey = new Map<string, { worker: Worker; updated: number }>();
  for (const [client, state] of states) {
    for (const r of readState(client, state, opts.updated?.(client) ?? 0)) {
      const key = keyOf(r);
      const self = client === opts.selfClient || (!!opts.selfUserId && r.userId === opts.selfUserId);
      const seen = byKey.get(key);
      if (!seen) {
        byKey.set(key, {
          updated: r.updated,
          worker: { key, userId: r.userId, name: r.name, kind: r.kind, agent: r.agent, where: r.where, label: r.label, slides: r.slides, file: r.file, color: r.color, clients: [client], self },
        });
        continue;
      }
      const w = seen.worker;
      if (!w.clients.includes(client)) w.clients.push(client);
      w.self ||= self;
      w.color ??= r.color;
      // The client that changed last says where the worker is now.
      if (r.updated > seen.updated || (r.updated === seen.updated && w.slides.length === 0 && r.slides.length > 0)) {
        seen.updated = r.updated;
        w.slides = r.slides;
        w.file = r.file ?? w.file;
        w.name = r.name;
      }
    }
  }
  return [...byKey.values()]
    .map((v) => v.worker)
    .sort((a, b) => a.name.localeCompare(b.name) || KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || a.key.localeCompare(b.key));
}

/** Workers by user, one group per person across tabs and places, in the order
 *  of {@link parseWorkers}. */
export function groupWorkers(workers: Worker[]): WorkerGroup[] {
  const groups = new Map<string, WorkerGroup>();
  for (const w of workers) {
    const key = w.userId ? `u:${w.userId}` : `n:${w.name}`;
    let g = groups.get(key);
    if (!g) groups.set(key, (g = { userId: w.userId, name: w.name, color: null, self: false, workers: [] }));
    g.workers.push(w);
    g.self ||= w.self;
    g.color ??= w.color;
    // The person's own place names the group.
    if (w.kind === "person") g.name = w.name;
  }
  return [...groups.values()];
}

// ---- the sync service's check of what clients say ----------------------------

/** A client's awareness state as the server relays it, or null to drop it: a
 *  client may not claim another user's id, nor speak for a hosted assistant. A
 *  state without a user id gets the grant's (older clients send none). */
export function checkClientPresence(state: unknown, userId: string): { state: unknown } | null {
  if (state === null) return { state };
  if (!isRecord(state)) return { state };
  if ("assistants" in state || state.kind === "assistant") return null;
  if (isRecord(state.worker) && state.worker.kind === "assistant") return null;
  if (!isRecord(state.user)) return { state };
  const id = state.user.id;
  if (id !== undefined && id !== userId) return null;
  return id === userId ? { state } : { state: { ...state, user: { ...state.user, id: userId } } };
}

// ---- the awareness update codec (y-protocols' format, lib0 encoding) -----------

export interface AwarenessEntry {
  client: number;
  clock: number;
  state: unknown;
}

/** The entries of an awareness update, or null when it does not parse. */
export function decodeAwarenessEntries(update: Uint8Array): AwarenessEntry[] | null {
  let pos = 0;
  const uint = (): number => {
    let num = 0;
    let mult = 1;
    for (;;) {
      if (pos >= update.length) throw new Error("short");
      const r = update[pos++]!;
      num += (r & 0x7f) * mult;
      if (r < 0x80) return num;
      mult *= 128;
      if (num > Number.MAX_SAFE_INTEGER) throw new Error("too large");
    }
  };
  const text = new TextDecoder("utf-8", { fatal: true });
  try {
    const n = uint();
    const out: AwarenessEntry[] = [];
    for (let i = 0; i < n; i++) {
      const client = uint();
      const clock = uint();
      const len = uint();
      if (pos + len > update.length) return null;
      const state = JSON.parse(text.decode(update.subarray(pos, pos + len))) as unknown;
      pos += len;
      out.push({ client, clock, state });
    }
    return out;
  } catch {
    return null;
  }
}

/** Entries back into an awareness update that y-protocols reads. */
export function encodeAwarenessEntries(entries: AwarenessEntry[]): Uint8Array {
  const bytes: number[] = [];
  const uint = (num: number) => {
    while (num > 0x7f) {
      bytes.push(0x80 | (num % 128));
      num = Math.floor(num / 128);
    }
    bytes.push(num);
  };
  const utf8 = new TextEncoder();
  uint(entries.length);
  for (const e of entries) {
    uint(e.client);
    uint(e.clock);
    const s = utf8.encode(JSON.stringify(e.state));
    uint(s.length);
    for (const b of s) bytes.push(b);
  }
  return new Uint8Array(bytes);
}

// ---- which slides a change touches ----------------------------------------------

/** The part of the build core's slide map this needs. */
export interface SlideFiles {
  slides: ReadonlyArray<{ file: string | null; uses?: readonly string[] }>;
}

/** A file shared by more slides than this (a chart component, the theme) names none. */
const MAX_USERS = 3;

/** The slides behind changed files (deck-relative paths): a slide whose own file it
 *  is, else the few slides that use it. 0-based, ascending. */
export function slidesOfFiles(map: SlideFiles | null | undefined, files: Iterable<string>): number[] {
  if (!map) return [];
  const out = new Set<number>();
  for (const f of files) {
    const own = map.slides.flatMap((s, i) => (s.file === f ? [i] : []));
    if (own.length > 0) {
      for (const i of own) out.add(i);
      continue;
    }
    const users = map.slides.flatMap((s, i) => (s.uses?.includes(f) ? [i] : []));
    if (users.length <= MAX_USERS) for (const i of users) out.add(i);
  }
  return cleanSlides([...out]);
}
