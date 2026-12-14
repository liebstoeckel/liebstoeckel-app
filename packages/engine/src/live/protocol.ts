// The live socket's contract as the browser sees it: the protocol version it sends
// and the close codes servers use. The servers' side lives in the live server's
// placement protocol; the engine cannot import it (the live server depends on the
// engine), so a live-server test keeps the two equal.

/** The live protocol this client speaks, sent as `v` on the socket URL. */
export const LIVE_PROTOCOL = 4;

/** Why a server refused an audience write (see the live server's protocol). */
export type RefusalReason = "busy" | "full" | "invalid";

/** Control messages servers send as text frames to protocol 2 clients. After `reset`
 *  the next binary frame is the whole session state, which replaces the client's doc.
 *  `resume` (protocol 3) is a secret the client sends back as `r` when it reconnects.
 *  `audience` (to presenters) is how many audience connections are open, and the cap.
 *  `acks` (protocol 4, before the session state) says the server acknowledges writes;
 *  then `ack` says it processed this client's binary frames up to the `n`th on the
 *  connection, counted from 1, and applied the `n`th unless `refused`. */
export type LiveNotice =
  | { t: "refused"; reason: RefusalReason; roots: string[] }
  | { t: "reset" }
  | { t: "refusing"; reason: Exclude<RefusalReason, "invalid"> | null }
  | { t: "resume"; token: string }
  | { t: "audience"; n: number; cap?: number }
  | { t: "acks" }
  | { t: "ack"; n: number; refused?: true };

/** How many people are connected to a live session, as presenters hear it. */
export interface AudienceCount {
  /** audience connections open now */
  n: number;
  /** the session's audience cap, when it has one */
  cap?: number;
}

const count = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;

const REASONS: readonly string[] = ["busy", "full", "invalid"];

/** Read a text frame as a notice; anything else (a newer server's message, garbage) is
 *  ignored. */
export function parseNotice(text: string): LiveNotice | null {
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    return null;
  }
  if (!v || typeof v !== "object") return null;
  const m = v as Record<string, unknown>;
  if (m.t === "refused" && typeof m.reason === "string" && REASONS.includes(m.reason)) {
    const roots = Array.isArray(m.roots) ? m.roots.filter((r): r is string => typeof r === "string").slice(0, 8) : [];
    return { t: "refused", reason: m.reason as RefusalReason, roots };
  }
  if (m.t === "reset") return { t: "reset" };
  if (m.t === "refusing" && (m.reason === null || m.reason === "busy" || m.reason === "full")) {
    return { t: "refusing", reason: m.reason };
  }
  if (m.t === "resume" && typeof m.token === "string" && /^[0-9a-f]{16,128}$/.test(m.token)) {
    return { t: "resume", token: m.token };
  }
  if (m.t === "acks") return { t: "acks" };
  if (m.t === "ack" && count(m.n) && m.n > 0) return m.refused === true ? { t: "ack", n: m.n, refused: true } : { t: "ack", n: m.n };
  if (m.t === "audience" && count(m.n)) {
    return count(m.cap) && m.cap > 0 ? { t: "audience", n: m.n, cap: m.cap } : { t: "audience", n: m.n };
  }
  return null;
}

/** WebSocket close codes shared by the live servers. */
export const LIVE_CLOSE = {
  /** The grant expired; reconnect with a fresh one. */
  GRANT_EXPIRED: 4001,
  /** The server is restarting; reconnect at once. */
  RESTARTING: 4003,
  /** The session moved to another server; reconnect at once. */
  MOVED: 4004,
  /** This client speaks a protocol the server no longer supports. */
  PROTOCOL_TOO_OLD: 4005,
  /** The talk ended; do not reconnect. */
  ENDED: 4006,
  /** One of this client's updates was dropped (the audience rate limit); reconnect
   *  and send the full state again so the later ones arrive. */
  DROPPED: 4007,
  /** The session is at its audience cap; reconnecting will not get in until someone
   *  leaves, so do not retry by yourself. */
  FULL: 4008,
} as const;

/** Where a live connection stands, for status displays. */
export type LiveStatus =
  /** first connect, not yet open */
  | "connecting"
  | "connected"
  /** lost, trying again (at once after a restart or move, with backoff otherwise) */
  | "reconnecting"
  /** the talk ended; the connection stays closed */
  | "ended"
  /** the session is at its audience cap; no retry until the viewer asks for one */
  | "full"
  /** the server refused this client's protocol; a reload fetches a current one */
  | "outdated";

export interface LiveState {
  status: LiveStatus;
  /** the server's explanation, for `outdated` */
  message?: string;
  /** the server keeps refusing this client's updates for coming too fast; it is
   *  resending them, a little slower */
  sending?: boolean;
  /** presenters: the server is refusing audience input right now, because a field is
   *  full or because it is short of memory (`busy`) */
  refusing?: "busy" | "full";
}

/** `url` with this client's protocol version. */
export function withLiveProtocol(url: string): string {
  return `${url}${url.includes("?") ? "&" : "?"}v=${LIVE_PROTOCOL}`;
}
