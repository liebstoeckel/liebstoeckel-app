import {
  Hub,
  createSession,
  roleForToken,
  injectBootstrap,
  injectLegalLinks,
  legalForPage,
  readsLegalMenu,
  injectWatermark,
  audienceScopeFromHtml,
  AudienceCounter,
  type LegalLinks,
  type Peer,
  type PeerRole,
  type Role,
  type Session,
} from "@liebstoeckel/live-server";
import { bearer, matchAccount, safeEqual } from "./auth";
import { mintGrant, verifyGrant } from "./grant";
import { NO_STORE, deniedPage, followsPresenterCookie, pageToken, presenterRedirect, viewerIdentity } from "./presenter-cookie";
import { closeReason, createRelayMetrics } from "./metrics";
import { containerMemoryLimit, memoryRoom, MEMORY_CEILING_SHARE } from "./memory";
import { withSpan, SpanKind, ctxFromHeaders } from "./tracing";
import {
  ACKS_SINCE,
  CLOSE,
  LIVE_PROTOCOL,
  NOTICES_SINCE,
  RESUME_SINCE,
  TOO_OLD_REASON,
  ackNotice,
  negotiateVersion,
  type LiveNotice,
  type SupportedVersions,
} from "@liebstoeckel/live-server/placement/protocol";
import type { ServerWebSocket } from "bun";
import { createHash } from "node:crypto";
import { SessionState, type Owners, type StateStorage } from "./state";
import { acceptsGzip, audienceHtml, notModified, pageEtag, preparePage, type PreparedPage } from "./page";
import { gzipSync } from "node:zlib";

/** Templated path for relay span names, collapse session ids so the span name stays bounded
 *  (`/sync/<id>` → `/sync/:id`), the trace-name equivalent of the metric cardinality rule. */
function tracePath(pathname: string): string {
  return pathname
    .replace(/^\/api\/sessions\/[^/]+/, "/api/sessions/:id")
    .replace(/^\/(s|sync)\/[^/]+/, "/$1/:id");
}

/** Pluggable object storage for session state. The hosted deploy wires a Bun S3
 *  client; the core stays storage-agnostic and testable. `list` and `delete` enable
 *  epoch-fenced state (sessions created with `x-session-epoch`); without them only
 *  the single-key snapshot (`x-snapshot-key`) is available. */
export interface RelayStorage {
  get(key: string): Promise<Uint8Array | null>;
  put(key: string, bytes: Uint8Array): Promise<void>;
  list?(prefix: string): Promise<string[]>;
  delete?(key: string): Promise<void>;
}

export interface RelayOptions {
  /** pre-shared account API tokens; a POST must present one as `Bearer` */
  accountTokens: readonly string[];
  port?: number;
  hostname?: string;
  /** public base URL for the links we hand back (e.g. https://relay.example).
   *  Omitted → derived from the request (honors x-forwarded-proto/host). */
  publicBaseUrl?: string;
  /** max uploaded deck size (bytes) */
  maxDeckBytes?: number;
  /** max concurrent sessions per account */
  maxSessionsPerAccount?: number;
  /** lifetime of a session that names none (`x-session-ttl-ms` absent); the doc and
   *  tokens are dropped after this */
  sessionTtlMs?: number;
  /** the longest lifetime a session may ask for with `x-session-ttl-ms`; a longer
   *  request is cut to this. Defaults to `sessionTtlMs` when that is set (a relay
   *  configured with one lifetime keeps it as the ceiling too), else to
   *  `MAX_SESSION_TTL_MS` (24 h). */
  maxSessionTtlMs?: number;
  /** inbound WS frame cap */
  maxFrameBytes?: number;
  /** keepalive period for each session Hub */
  keepaliveMs?: number;
  /** Updates within this many ms of each other reach each peer as one merged frame
   *  (the first after a quiet spell goes out at once). 0 sends every update on its own. */
  broadcastCoalesceMs?: number;
  /** object storage for session snapshots. Sessions created with an
   *  `x-snapshot-key` header are seeded from it on create and snapshotted to it on a
   *  timer + on end; absent → no persistence (the trusted/transient relay). */
  storage?: RelayStorage;
  /** snapshot debounce period (ms) for persisted sessions. */
  snapshotMs?: number;
  /** update-log flush period (ms) for epoch-fenced sessions. */
  logFlushMs?: number;
  /** how often (ms) an epoch-fenced session checks whether it was replaced or ended. */
  fenceMs?: number;
  /** per-audience-peer write rate (enforced sessions). */
  audienceRate?: { capacity: number; refillPerSec: number };
  /** Resident memory (bytes) at which the relay stops taking audience writes, so a pod
   *  full of large sessions refuses writes instead of being killed with all of them.
   *  Defaults to 85% of the container's memory limit; 0 turns it off. */
  audienceMemoryCeiling?: number;
  /** Replaces the memory check that decides whether audience writes are taken (tests). */
  admitAudience?: () => boolean;
  /** Lower per-field entry caps for audience writes, to try out a full field on a test
   *  cluster. Never above the built-in caps. */
  audienceEntryCap?: number;
  /** How long after the last refused audience write presenters hear that writes are
   *  taken again (ms). */
  refusingQuietMs?: number;
  /** Shortest gap between two session states sent to one viewer after refusals (ms). */
  resetMinGapMs?: number;
  /** image tag for the `liebstoeckel_relay_build_info` metric. */
  version?: string;
  /** The live protocol versions this relay speaks. Defaults to the current ones; tests
   *  pass an older range to stand in for a relay that predates a version. */
  liveProtocol?: SupportedVersions;
  /** The holder identity of this process's liveness lease (hosted). Reported with
   *  every created session and in /stats, so the control plane can tell a restarted
   *  pod (a new holder, empty memory) from the one it placed the session on. */
  holder?: string;
  /** The operator's Impressum, privacy notice and report form. When set, every
   *  audience and presenter page carries a small row linking the three (the report
   *  link prefilled with the session's link), white-labelled sessions too. Absent →
   *  no row, and free sessions keep the plain provenance badge. */
  legalLinks?: LegalLinks;
}

interface RelaySession {
  id: string;
  account: string;
  hub: Hub;
  /** the built deck HTML (no bootstrap yet, injected per request) */
  html: string;
  /** whether the deck's engine follows the presenter cookie exchange (0.4 and later);
   *  an older deck keeps its presenter `?t=` in the address, which its phone link needs */
  presenterCookie: boolean;
  /** the deck's engine shows the legal links in its own menu (read once from the HTML) */
  legalMenu: boolean;
  /** The audience's copy of the page, compressed once, built at the first viewer request. */
  audience?: PreparedPage;
  session: Session;
  /** privileged peer token: the local deck-runner that applies server-plugin effects */
  runnerToken: string;
  createdAt: number;
  /** effective lifetime (ms), the plan duration for hosted sessions,
   *  else the relay default. */
  ttlMs: number;
  /** hosted live: write-scope enforce audience peers. */
  enforce: boolean;
  /** max concurrent audience peers (plan's liveAudienceCap); undefined = uncapped. */
  audienceCap?: number;
  /** connected audience peers (for the cap, and the count presenters see), and the
   *  most there were at once (the session's peak audience on this relay). */
  count: AudienceCounter;
  /** The session's stable join link (hosted: the control plane's `/live/<slug>`), which
   *  the deck shows as its QR. Absent → the relay's own viewer link. */
  joinUrl?: string;
  /** a signed viewer grant for this session, for the relay's own viewer link */
  viewerGrant: string;
  /** show the "Published with liebstoeckel" provenance badge (free tier). */
  watermark: boolean;
  /** days the host keeps what the audience writes after the session (hosted, set by
   *  the control plane from the org's plan); undefined = not kept. Shown to viewers
   *  so a plugin can say so where they type. */
  audienceInputKeptDays?: number;
  /** object-storage key for this session's Yjs snapshot, if persisted. */
  snapshotKey?: string;
  /** epoch-fenced state (hosted, placed by the control plane); replaces snapshotKey. */
  state?: SessionState;
  ttl?: ReturnType<typeof setTimeout>;
  snap?: ReturnType<typeof setInterval>;
  log?: ReturnType<typeof setInterval>;
  fence?: ReturnType<typeof setInterval>;
  /** open sockets, closed with a reason when the session goes away */
  sockets: Set<ServerWebSocket<WSData>>;
  /** The owner keys (`ownerKey`) of the resume tokens handed to this session's viewers
   *  (protocol 3+), here or, restored from the stored state, on the relay that held the
   *  session before. The tokens themselves are kept nowhere. */
  owners: Set<string>;
  /** Set while the session is being stored and closed (a restart): its page is still
   *  served, sockets are closed at once with `restarting`, nothing is written. */
  closing?: boolean;
  /** Audience writes are being refused for being full or the relay being short of
   *  memory; presenters are told, and told again when they are taken. */
  refusing?: { reason: "busy" | "full"; quiet?: ReturnType<typeof setTimeout> };
}

/** How long after the last refused audience write presenters are told writes are taken
 *  again, unless an accepted write says so earlier (after a memory stop). */
export const REFUSING_QUIET_MS = 10_000;

/** Shortest gap between two session states sent to one viewer after refusals. The state
 *  is the whole doc, and a memory stop is the worst moment to build it for every tap. */
export const RESET_MIN_GAP_MS = 2_000;

export interface RelayServer {
  port: number;
  baseUrl: string;
  sessions: Map<string, RelaySession>;
  /** operational counters, snapshot write failures so a
   *  silently-lost result surfaces in logs/metrics instead of vanishing. */
  stats(): { snapshotFailures: number };
  /** Stop taking writes and store every session: close the sockets with `restarting`,
   *  then write each session's final state. The sessions stay listed (pages are served,
   *  new sockets are closed with `restarting` at once) until `stop`, so a request that
   *  still reaches this process during a restart gets the page instead of a 403, and
   *  the caller can let the control plane place them elsewhere first. Takes no new
   *  sessions from here on. */
  drain(): Promise<void>;
  /** Flush every active session's final snapshot, then tear down. Awaitable so a
   *  SIGTERM handler can guarantee the writes land before the process exits
   *  (the racy fire-and-forget path lost results). */
  stop(): Promise<void>;
}

type WSData = {
  sessionId: string;
  peer: Peer | null;
  role: PeerRole;
  tooOld?: boolean;
  /** the negotiated live protocol version */
  version: number;
  /** binary frames this client sent on this connection, for its acks (protocol 4+) */
  frames: number;
  /** a presenter by grant (not the runner): gets the `refusing` notices */
  presenter: boolean;
  /** viewers: who this client is across reconnects, for the Yjs client ids it may
   *  write (the resume token on protocol 3+, the participant id before) */
  owner?: string;
  /** viewers on protocol 3+: the resume token to send when the socket opens */
  resume?: string;
  /** when this viewer last got the session state after a refusal, and the pending one */
  resetAt?: number;
  resetTimer?: ReturnType<typeof setTimeout>;
};

/** The owner key of a viewer's resume token: who that viewer is, for the Yjs client ids
 *  it may write. A digest, so the stored session state never holds a token. */
export function ownerKey(token: string): string {
  return `r:${createHash("sha256").update(token).digest("base64url").slice(0, 22)}`;
}

/** The owners a Hub stores with the session state: those of resume tokens only. */
function storedOwners(hub: Hub): Owners {
  return hub.ownerEntries().filter(([, owner]) => owner.startsWith("r:"));
}

/** What a resume token the relay hands out looks like (`hex()`). */
const RESUME_TOKEN = /^[0-9a-f]{32}$/;

const hex = (bytes = 16): string => {
  const a = new Uint8Array(bytes);
  crypto.getRandomValues(a);
  return Array.from(a, (b) => b.toString(16).padStart(2, "0")).join("");
};

/** The longest a session may run (24 h): the longest live session any plan sells.
 *  The control plane asks for each session's plan duration, and the relay keeps it up
 *  to this bound. */
export const MAX_SESSION_TTL_MS = 24 * 60 * 60 * 1000;

const DEFAULTS = {
  maxDeckBytes: 8 * 1024 * 1024,
  // Per-pod safety valve, NOT the platform ceiling: real
  // concurrency is gated by per-org entitlements + per-pod capacity in the control
  // plane's choosePod, and sessions spread across the StatefulSet's pods. This just
  // backstops a single pod's RAM.
  maxSessionsPerAccount: 200,
  sessionTtlMs: 6 * 60 * 60 * 1000,
  maxFrameBytes: 4 * 1024 * 1024,
  // Well inside the live client's watchdog, so a hung relay is left within about 35 s.
  keepaliveMs: 10_000,
  broadcastCoalesceMs: 50,
  snapshotMs: 20_000,
  logFlushMs: 1_500,
  fenceMs: 10_000,
  audienceRate: { capacity: 20, refillPerSec: 5 },
};

/** Resolve the public http/ws origins for the links we return. */
function originOf(req: Request, opts: RelayOptions): { http: string; ws: string } {
  if (opts.publicBaseUrl) {
    const b = opts.publicBaseUrl.replace(/\/$/, "");
    return { http: b, ws: b.replace(/^http/i, "ws") };
  }
  const url = new URL(req.url);
  const proto = req.headers.get("x-forwarded-proto") ?? (url.protocol === "https:" ? "https" : "http");
  const host = req.headers.get("x-forwarded-host") ?? url.host;
  return { http: `${proto}://${host}`, ws: `${proto === "https" ? "wss" : "ws"}://${host}` };
}

/** A host a plain-http join link may point at: this machine or a private network. */
const LOCAL_HOST = /^(localhost|127(\.\d{1,3}){3}|\[::1\]|10(\.\d{1,3}){3}|192\.168(\.\d{1,3}){2}|172\.(1[6-9]|2\d|3[01])(\.\d{1,3}){2}|[a-z0-9-]+\.local)$/i;

/** The join link the control plane names for a session (`x-join-url`), shown in the
 *  deck as its QR: an absolute https URL of sensible length (plain http only on this
 *  machine or a private network, for local setups), else none. */
export function joinLink(value: string | null): string | undefined {
  const v = value?.trim();
  if (!v || v.length > 512) return undefined;
  try {
    const u = new URL(v);
    if (u.username || u.password) return undefined;
    if (u.protocol === "https:") return u.href;
    return u.protocol === "http:" && LOCAL_HOST.test(u.hostname) ? u.href : undefined;
  } catch {
    return undefined;
  }
}

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/** Resolve a session's role for a token: presenter/viewer (public) or runner
 *  (the privileged deck-runner peer). null = deny. */
function relayRole(s: RelaySession, token: string | null): Role | "runner" | null {
  if (!token) return null;
  if (safeEqual(s.runnerToken, token)) return "runner";
  return roleForToken(s.session, token);
}

/** Resolve a connection's role from `?t=…`, preferring a **signed grant**:
 *  the control plane mints presenter/viewer grants the relay verifies statelessly with
 *  the session's account token, no per-session token lookup. Falls back to the raw
 *  session tokens (CLI presenter/viewer) and the runner token. null = deny. */
function resolveRole(s: RelaySession, token: string | null, now: number): Role | "runner" | null {
  if (!token) return null;
  const g = verifyGrant(token, s.account, now);
  if (g && g.session === s.id && (g.role === "presenter" || g.role === "viewer")) return g.role;
  return relayRole(s, token);
}

/** A public relay: account-token-gated deck upload, opaque-origin deck serving,
 *  and a token-gated Yjs WebSocket per session. Decks run their code locally (the
 *  runner connects as a privileged peer); the relay only relays + serves bytes. */
export function createRelay(opts: RelayOptions): RelayServer {
  const cfg = { ...DEFAULTS, ...opts, maxSessionTtlMs: opts.maxSessionTtlMs ?? opts.sessionTtlMs ?? MAX_SESSION_TTL_MS };
  if (!opts.accountTokens.length) throw new Error("createRelay: at least one account token is required");
  const sessions = new Map<string, RelaySession>();
  const limit = containerMemoryLimit();
  const hasRoom =
    cfg.admitAudience ??
    memoryRoom(cfg.audienceMemoryCeiling ?? (limit ? Math.floor(limit * MEMORY_CEILING_SHARE) : undefined));
  const refusingQuietMs = cfg.refusingQuietMs ?? REFUSING_QUIET_MS;
  const resetMinGapMs = cfg.resetMinGapMs ?? RESET_MIN_GAP_MS;
  const audienceCaps =
    cfg.audienceEntryCap && cfg.audienceEntryCap > 0
      ? { entries: cfg.audienceEntryCap, tallyEntries: cfg.audienceEntryCap }
      : undefined;
  let snapshotFailures = 0;
  /** The sessions this relay holds, not counting those closing for a restart. */
  const liveCount = (): number => {
    let n = 0;
    for (const s of sessions.values()) if (!s.closing) n++;
    return n;
  };
  // Process start time, reported in /stats so the reconciler can tell when a pod has
  // RESTARTED (same name, fresh memory) and re-provision sessions it lost, not just when
  // a pod is gone.
  const startedAt = Date.now();
  // Drain flag: the reconciler cordons a pod (POST /cordon)
  // to stop NEW placement while existing sessions finish. Reported in /stats so the
  // control plane's choosePod skips it; in-memory, so a recreated pod starts uncordoned.
  let cordoned = false;

  // Metrics. Per-instance registry; scrape-time gauges are read
  // from the live `sessions` map. Served bearer-gated at GET /metrics below.
  const metrics = createRelayMetrics(opts.version ?? process.env.PRESENT_RELAY_VERSION ?? "unknown");
  metrics.registry.onCollect(() => {
    let audience = 0;
    let deckBytes = 0;
    for (const s of sessions.values()) {
      audience += s.count.n;
      deckBytes += Buffer.byteLength(s.html, "utf8") + (s.audience?.heldBytes ?? 0);
    }
    metrics.sessions.set(liveCount());
    metrics.audiencePeers.set(audience);
    metrics.deckBytes.set(deckBytes);
    metrics.cordoned.set(cordoned ? 1 : 0);
    metrics.startedAt.set(Math.floor(startedAt / 1000));
  });

  const persist = async (s: RelaySession) => {
    if (!cfg.storage || (!s.snapshotKey && !s.state)) return;
    metrics.snapshotWrites.inc();
    try {
      if (s.state) await s.state.snapshot(s.hub.snapshot(), storedOwners(s.hub));
      else await cfg.storage.put(s.snapshotKey!, s.hub.snapshot());
    } catch (e) {
      // Best-effort: a failed write must never crash the relay, but it must NOT be
      // silent (results would vanish). Structured log + a counter.
      snapshotFailures++;
      metrics.snapshotFailures.inc();
      console.error(
        JSON.stringify({ level: "error", msg: "relay snapshot persist failed", key: s.snapshotKey, err: String(e) }),
      );
    }
  };

  /** Tear a session down. `ended` and `restarting` store the final state first
   *  (results survive); `moved` stores nothing, another pod owns the session now.
   *  Every socket is closed with the matching code, so clients act at once instead
   *  of waiting for a watchdog, and the audience count follows. */
  /** Send a control message, to clients that take them. */
  const notify = (socket: ServerWebSocket<WSData>, notice: LiveNotice): void => {
    if (socket.data.version < NOTICES_SINCE) return;
    try {
      socket.send(JSON.stringify(notice));
    } catch {
      /* closing */
    }
  };

  /** Send a viewer the whole session state to replace its doc with. */
  const sendReset = (socket: ServerWebSocket<WSData>, s: RelaySession): void => {
    socket.data.resetTimer = undefined;
    socket.data.resetAt = Date.now();
    if (!s.sockets.has(socket)) return;
    const state = s.hub.snapshot();
    notify(socket, { t: "reset" });
    metrics.wsFrames.inc({ dir: "out" });
    metrics.wsBytes.inc({ dir: "out" }, state.byteLength);
    try {
      socket.send(state);
    } catch {
      /* closing */
    }
  };

  /** Tell a viewer its write was refused, then send it the whole session state: its own
   *  tab still shows the write, and the client replaces its doc with this state so it
   *  shows what the presenter has. The state goes at most every RESET_MIN_GAP_MS per
   *  viewer (later refusals within the gap share one). A refused update that only
   *  deletes gets neither: the viewer did not add anything that could be missing, and a
   *  plugin's own housekeeping (expired reactions) would otherwise cost a whole state
   *  per viewer per second during a memory stop. A client too old for notices gets
   *  nothing new. */
  const tellRefused = (
    socket: ServerWebSocket<WSData>,
    reason: "busy" | "full" | "invalid",
    info: { roots: string[]; adds: boolean },
    s: RelaySession,
  ): void => {
    if (socket.data.version < NOTICES_SINCE || !info.adds) return;
    notify(socket, { t: "refused", reason, roots: info.roots });
    if (socket.data.resetTimer) return;
    const wait = (socket.data.resetAt ?? -Infinity) + resetMinGapMs - Date.now();
    if (wait <= 0) return sendReset(socket, s);
    socket.data.resetTimer = setTimeout(() => sendReset(socket, s), wait);
  };

  /** Presenters see a notice while audience writes are refused for being full or for a
   *  memory stop. It goes away once writes are taken again: at the next accepted write
   *  after a memory stop, or after a quiet spell with no refusal. */
  const setRefusing = (s: RelaySession, reason: "busy" | "full" | null): void => {
    if (s.refusing?.quiet) clearTimeout(s.refusing.quiet);
    const changed = (s.refusing?.reason ?? null) !== reason;
    if (reason === null) {
      s.refusing = undefined;
    } else {
      const quiet = setTimeout(() => setRefusing(s, null), refusingQuietMs);
      (quiet as { unref?: () => void }).unref?.();
      s.refusing = { reason, quiet };
    }
    if (!changed) return;
    for (const socket of s.sockets) if (socket.data.presenter) notify(socket, { t: "refusing", reason });
  };

  /** What presenters hear about the audience: how many are connected, and the cap. */
  const audienceNotice = (s: RelaySession): LiveNotice => ({
    t: "audience",
    n: s.count.n,
    ...(s.audienceCap !== undefined ? { cap: s.audienceCap } : {}),
  });

  /** Tell every presenter of a session how many are connected (the counter throttles). */
  const announceAudience = (s: RelaySession): void => {
    if (s.closing) return;
    const notice = audienceNotice(s);
    for (const socket of s.sockets) if (socket.data.presenter) notify(socket, notice);
  };

  // The sockets close BEFORE the final state is stored: a write the relay took after the
  // snapshot was taken would be in no stored state, and the next relay would not know it.
  // A write still on its way is in the client's doc, which it sends again on reconnect.
  // `keep`: the session stays listed, as `closing` (a restart, see `drain`).
  const dropSession = async (
    s: RelaySession,
    reason: "ended" | "moved" | "restarting" = "ended",
    keep = false,
  ): Promise<void> => {
    if (s.closing) return;
    s.closing = true;
    if (s.ttl) clearTimeout(s.ttl);
    if (s.snap) clearInterval(s.snap);
    if (s.log) clearInterval(s.log);
    if (s.fence) clearInterval(s.fence);
    if (s.refusing?.quiet) clearTimeout(s.refusing.quiet);
    s.count.destroy();
    if (!keep && sessions.get(s.id) === s) sessions.delete(s.id);
    const code = reason === "moved" ? CLOSE.MOVED : reason === "restarting" ? CLOSE.RESTARTING : CLOSE.ENDED;
    for (const socket of [...s.sockets]) {
      // nothing it sends from now on is applied
      socket.data.peer?.leave();
      socket.data.peer = null;
      socket.close(code, reason);
    }
    if (reason === "moved") s.state?.stop();
    else await persist(s);
    s.state?.stop();
    s.hub.destroy();
  };

  // POST /api/sessions, create a live session from an uploaded deck. A closure over
  // cfg/sessions/metrics/persist/dropSession; returns the session-info JSON, or a reject response
  // (401/503/413/400/429) with the matching metric incremented.
  const handleCreateSession = async (req: Request): Promise<Response> => {
    const account = matchAccount(cfg.accountTokens, bearer(req));
    if (!account) {
      metrics.sessionRejects.inc({ reason: "unauthorized" });
      return json({ error: "unauthorized" }, 401);
    }
    // The control plane names the live protocol it expects (`x-live-protocol`; none
    // means version 1): one this relay no longer speaks is refused before any work.
    const version = negotiateVersion(req.headers.get("x-live-protocol"), cfg.liveProtocol ?? LIVE_PROTOCOL);
    if (!version.ok) {
      metrics.sessionRejects.inc({ reason: "protocol" });
      return json({ error: version.message }, version.status);
    }
    // Cordoned pods take no new sessions, a backstop; placement already skips us.
    if (cordoned) {
      metrics.sessionRejects.inc({ reason: "cordoned" });
      return json({ error: "relay draining" }, 503);
    }

    const declared = Number(req.headers.get("content-length") ?? "0");
    if (declared > cfg.maxDeckBytes) {
      metrics.sessionRejects.inc({ reason: "too_large" });
      return json({ error: "deck too large" }, 413);
    }
    const html = await req.text();
    if (Buffer.byteLength(html, "utf8") > cfg.maxDeckBytes) {
      metrics.sessionRejects.inc({ reason: "too_large" });
      return json({ error: "deck too large" }, 413);
    }
    if (!html.trim()) {
      metrics.sessionRejects.inc({ reason: "empty" });
      return json({ error: "empty deck" }, 400);
    }

    const count = [...sessions.values()].filter((s) => s.account === account).length;
    if (count >= cfg.maxSessionsPerAccount) {
      metrics.sessionRejects.inc({ reason: "quota" });
      return json({ error: "session quota reached" }, 429);
    }

    // Hosted live: the control plane opts a session into audience
    // write-scope enforcement (scope read from the deck's own embedded manifest)
    // and names the object-storage key its Yjs snapshot persists to.
    const enforce = req.headers.get("x-live-enforce") === "1";
    const snapshotKey = req.headers.get("x-snapshot-key") || undefined;
    // Plan limits the control plane passes per session: the duration (a free session
    // ends after its hour, a Team session runs its full day) and the audience cap. A
    // requested duration is kept up to the relay's bound; none asked, the relay default.
    const reqTtl = Number(req.headers.get("x-session-ttl-ms") ?? "");
    const ttlMs = Number.isFinite(reqTtl) && reqTtl > 0 ? Math.min(reqTtl, cfg.maxSessionTtlMs) : cfg.sessionTtlMs;
    const capHdr = Number(req.headers.get("x-audience-cap") ?? "");
    const audienceCap = Number.isFinite(capHdr) && capHdr > 0 ? capHdr : undefined;
    const watermark = req.headers.get("x-watermark") === "1";
    const joinUrl = joinLink(req.headers.get("x-join-url"));
    const keptHdr = Number(req.headers.get("x-audience-input-kept-days") ?? "");
    const audienceInputKeptDays = Number.isSafeInteger(keptHdr) && keptHdr > 0 ? keptHdr : undefined;
    // Stable session id across re-provision: the control plane re-creates
    // a recovered session under the SAME id on a new pod, so the audience URL
    // (`/s/<id>?t=<grant>`) and its stateless grant stay valid, only the pod the
    // multi-layer ForwardAuth route resolves to changes. Absent (CLI) → relay mints one.
    const providedId = (req.headers.get("x-session-id") || "").trim() || undefined;
    // Epoch-fenced state (hosted): the control plane bumps the epoch on every
    // (re)placement and names the org the state lives under. Needs a listable store.
    const epochHdr = Number(req.headers.get("x-session-epoch") ?? "");
    const stateOrg = (req.headers.get("x-state-org") || "").trim();
    const fenced =
      providedId !== undefined && Number.isSafeInteger(epochHdr) && epochHdr > 0 && stateOrg !== "" &&
      !!cfg.storage?.list && !!cfg.storage?.delete;

    const session = createSession();
    // A talk placed again on the relay that already holds it (the control plane placed
    // it twice in a row, or recovered it onto the same pod): the old entry's state is
    // newer than anything stored (a move stores nothing), so it is carried over, and
    // the old entry stays listed as closing until the new one replaces it, so the page
    // keeps loading meanwhile.
    let carried: { doc: Uint8Array; owners: Owners } | undefined;
    let stale: RelaySession | undefined;
    if (providedId) {
      stale = sessions.get(providedId);
      if (stale) {
        if (stale.state && stale.state.epoch >= epochHdr) {
          metrics.sessionRejects.inc({ reason: "stale_epoch" });
          return json({ error: "a newer placement of this session is already here" }, 409);
        }
        // taken in the same turn as the sockets close below: nothing can arrive between
        if (!stale.closing) carried = { doc: stale.hub.snapshot(), owners: storedOwners(stale.hub) };
        await dropSession(stale, "moved", true);
      }
      session.id = providedId;
    }
    /** Give up: the old entry, if any, goes now. */
    const unlistStale = () => {
      if (stale && providedId && sessions.get(providedId) === stale) sessions.delete(providedId);
    };
    let state: SessionState | undefined;
    let seed: Uint8Array | null = null;
    let restored: Owners = [];
    if (fenced) {
      try {
        const opened = await SessionState.open({
          storage: cfg.storage as StateStorage,
          org: stateOrg,
          session: providedId!,
          epoch: epochHdr,
        });
        if (opened === "stale") {
          unlistStale();
          metrics.sessionRejects.inc({ reason: "stale_epoch" });
          return json({ error: "a newer placement of this session exists" }, 409);
        }
        state = opened.state;
        seed = opened.seed;
        restored = opened.owners;
      } catch (e) {
        unlistStale();
        metrics.sessionRejects.inc({ reason: "storage" });
        console.error(JSON.stringify({ level: "error", msg: "relay state load failed", session: providedId, err: String(e) }));
        return json({ error: "session state unavailable" }, 503);
      }
    }
    const hub = new Hub({
      keepaliveMs: cfg.keepaliveMs,
      coalesceMs: cfg.broadcastCoalesceMs,
      audience: enforce
        ? { scope: audienceScopeFromHtml(html), rate: cfg.audienceRate, admit: hasRoom, caps: audienceCaps }
        : undefined,
      // Who owns which client id is stored with the state (viewers on protocol 3 only:
      // the participant id older clients are known by is not stored).
      onOwner: state
        ? (client, owner) => {
            if (owner.startsWith("r:")) state!.noteOwner(client, owner);
          }
        : undefined,
    });
    // Re-seed from the stored state: the previous epoch's, or (a session placed
    // before epochs, or unfenced) the single snapshot key.
    if (seed) {
      hub.seed(seed);
      // A viewer that comes back from the relay before may continue its own ids, so the
      // writes the stored state missed (in flight during a move, or after the last log
      // flush before a crash) arrive with its resync instead of being refused.
      hub.adopt(restored.filter(([, owner]) => owner.startsWith("r:")));
      metrics.snapshotSeed.inc({ result: "hit" });
    } else if (cfg.storage && snapshotKey) {
      try {
        const prior = await cfg.storage.get(snapshotKey);
        if (prior) {
          hub.seed(prior);
          metrics.snapshotSeed.inc({ result: "hit" });
        } else {
          metrics.snapshotSeed.inc({ result: "miss" });
        }
      } catch {
        /* no prior snapshot / unreadable → start fresh */
        metrics.snapshotSeed.inc({ result: "error" });
      }
    }
    if (carried) {
      hub.seed(carried.doc);
      hub.adopt(carried.owners);
      restored = [...restored, ...carried.owners];
    }
    const exp = Date.now() + ttlMs;
    const rs: RelaySession = {
      id: session.id,
      account,
      hub,
      html,
      presenterCookie: followsPresenterCookie(html),
      legalMenu: readsLegalMenu(html),
      session,
      runnerToken: hex(),
      createdAt: exp - ttlMs,
      ttlMs,
      enforce,
      audienceCap,
      // presenters hear the count (set below, once the session exists)
      count: new AudienceCounter(() => undefined),
      joinUrl,
      viewerGrant: mintGrant({ session: session.id, role: "viewer", exp }, account),
      watermark,
      audienceInputKeptDays,
      snapshotKey: state ? undefined : snapshotKey,
      state,
      sockets: new Set(),
      owners: new Set([...restored.map(([, owner]) => owner), ...(carried ? stale!.owners : [])]),
    };
    rs.count = new AudienceCounter(() => announceAudience(rs));
    const unref = (t: unknown) => (t as { unref?: () => void }).unref?.();
    rs.ttl = setTimeout(() => void dropSession(rs), ttlMs);
    unref(rs.ttl);
    if (state) {
      // Every change goes to the update log within ~1.5 s, so a crash loses at most
      // that much (the presenter's client resends its own state on reconnect).
      hub.doc.on("update", (update: Uint8Array) => state!.note(update));
      // The first snapshot makes this epoch visible at once: an older owner still
      // running learns at its next fence check that it was replaced.
      await persist(rs);
      rs.log = setInterval(() => {
        state!.flushLog().catch((e) => {
          snapshotFailures++;
          metrics.snapshotFailures.inc();
          console.error(JSON.stringify({ level: "error", msg: "relay log flush failed", session: rs.id, err: String(e) }));
        });
      }, cfg.logFlushMs);
      unref(rs.log);
      rs.fence = setInterval(() => {
        state!.fence().then(
          (result) => {
            if (result === "owner" || sessions.get(rs.id) !== rs) return;
            metrics.sessionFenced.inc({ result });
            void dropSession(rs, result === "ended" ? "ended" : "moved");
          },
          () => undefined, // storage unreachable: keep serving, check again later
        );
      }, cfg.fenceMs);
      unref(rs.fence);
    }
    if (cfg.storage && (snapshotKey || state)) {
      rs.snap = setInterval(() => void persist(rs), cfg.snapshotMs);
      unref(rs.snap);
    }
    sessions.set(rs.id, rs);
    metrics.sessionCreates.inc();

    // Mint signed, expiring presenter/viewer grants, the links carry
    // these, and the relay verifies them statelessly with the account token; no
    // per-session token is stored client-side. (Raw tokens are still returned for
    // CLI/runner back-compat.)
    const presenterGrant = mintGrant({ session: rs.id, role: "presenter", exp }, account);
    const viewerGrant = rs.viewerGrant;

    const { http, ws } = originOf(req, opts);
    return json({
      id: rs.id,
      ...(opts.holder ? { holder: opts.holder } : {}),
      presenterToken: session.presenterToken,
      viewerToken: session.viewerToken,
      runnerToken: rs.runnerToken,
      presenterGrant,
      viewerGrant,
      expiresAt: exp,
      protocol: version.version,
      urls: {
        presenter: `${http}/s/${rs.id}?t=${presenterGrant}`,
        viewer: `${http}/s/${rs.id}?t=${viewerGrant}`,
        sync: `${ws}/sync/${rs.id}`,
      },
    });
  };

  // GET /s/:id, serve the deck to a grant-bearing presenter/viewer in an opaque sandbox.
  // A closure over sessions; returns the sandboxed HTML, or a 403 on a
  // missing/invalid/expired grant (runner tokens are WS-only and may not load the page).
  //
  // A presenter grant in `?t=` is moved into a cookie at once: the answer is a 303 to the
  // same page without `t`, so the grant never stays in the address bar or the history of
  // a tab that may be projected or screen-shared. Reloads and the `P` pop-out then come
  // back with the cookie (or with `t` again, which repeats the exchange). A deck built
  // with an engine older than 0.4 builds its phone link from the address, so it is served
  // with `t` in place instead (still never cached). Viewer links
  // keep their `t`: they are meant to be shared. A viewer page sets a cookie of its own
  // that keeps the browser's participant id, never a role.
  const serveDeck = (req: Request, url: URL, id: string): Response => {
    const s = sessions.get(id);
    const { token, fromCookie } = s ? pageToken(url, req.headers.get("cookie"), s.id) : { token: null, fromCookie: false };
    const role = s ? resolveRole(s, token, Date.now()) : null;
    // A cookie only ever stands for a presenter; anything else in it is refused.
    if (!s || !role || role === "runner" || !token || (fromCookie && role !== "presenter")) {
      metrics.grantDenials.inc();
      return deniedPage(url.searchParams.has("t"));
    }
    const { http, ws } = originOf(req, opts);
    const secure = http.startsWith("https:");
    if (role === "presenter" && !fromCookie) {
      if (s.presenterCookie) return presenterRedirect(url, s.id, token, secure);
      metrics.legacyPresenterPages.inc();
    }
    // A viewer's participant id (what its votes are keyed by) stays with the browser, not
    // the address: a copied link opened elsewhere is a new participant, a reload or a
    // re-scan here is the same one. The cookie ends with the grant (or the session).
    const now = Date.now();
    const endsAt = verifyGrant(token, s.account, now)?.exp ?? s.createdAt + s.ttlMs;
    const identity =
      role === "viewer" ? viewerIdentity(req.headers.get("cookie"), s.id, url.pathname, secure, endsAt, now) : null;
    const wsUrl = `${ws}/sync/${s.id}?t=${token}`;
    // What the deck's QR and join card show: the session's stable join link when the
    // control plane gave one, else this relay's link with a signed viewer grant. Never the
    // raw viewer token, which a new placement of the session (a pod move) replaces.
    const viewer = s.joinUrl ?? `${http}/s/${s.id}?t=${s.viewerGrant}`;
    // The legal links name the session the way the audience knows it: the stable join
    // link, else this relay's audience link (a viewer grant, never the presenter's).
    const legal = cfg.legalLinks ? legalForPage(cfg.legalLinks, viewer) : undefined;
    const boot = {
      ws: wsUrl,
      session: s.id,
      role,
      token,
      participant: identity?.participant ?? "",
      viewer,
      ...(s.audienceInputKeptDays ? { audienceInputKeptDays: s.audienceInputKeptDays } : {}),
      ...(legal ? { legal } : {}),
    };
    // Opaque-origin isolation: no allow-same-origin → the deck can't reach
    // the relay's cookies/API/DOM, and each load is a fresh opaque origin
    // (deck-to-deck isolation). connect-src pins the live socket to us.
    // `allow-popups` enables the presenter pop-out (P → window.open of
    // /s/:id?t=<presenter grant>#presenter, exchanged like any presenter link), the popup is itself served
    // sandboxed by the relay and syncs through the Hub, so isolation holds.
    // Without it window.open throws in the sandbox.
    // `allow-fullscreen` is NOT a valid CSP `sandbox` token (it's an
    // iframe/Permissions-Policy feature), browsers reject it and log a
    // console error. Fullscreen for this top-level doc is governed by the
    // Fullscreen API / Permissions-Policy, not the sandbox directive.
    //
    // `default-src 'none'` + a single-file allowlist: a deck inlines all
    // assets, so it needs zero external origins. This blocks remote code
    // (`<script src=evil>`) and GET-beacon exfil
    // (`new Image().src='https://evil/?x'`) that `connect-src` can't pin.
    // Mirrors the dashboard's static-share CSP, but keeps `connect-src`
    // to our sync socket and `allow-popups` for the presenter pop-out.
    // `allow-popups-to-escape-sandbox`: a tab the deck opens (the legal row's links, a
    // link in a slide) is an ordinary page, not one stuck in this sandbox, so a form
    // there can be sent. The relay's own pages carry this policy themselves, so the
    // presenter pop-out stays sandboxed.
    const csp = `default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; connect-src ${ws} ${http}; frame-ancestors 'none'; sandbox allow-scripts allow-popups allow-popups-to-escape-sandbox`;
    // The legal row: the three links for a deck whose engine cannot show them, else only
    // the free tier's badge, with the links held back for the engine's menu (and shown by
    // the row after all if the engine never takes them).
    const withLegal = (html: string, as: Role): string =>
      cfg.legalLinks
        ? injectLegalLinks(html, { links: cfg.legalLinks, page: viewer, role: as, watermark: as === "viewer" && s.watermark, menu: s.legalMenu })
        : as === "viewer" && s.watermark
          ? injectWatermark(html)
          : html;
    const gzip = acceptsGzip(req.headers.get("accept-encoding"));
    const base: Record<string, string> = {
      "content-type": "text/html; charset=utf-8",
      "content-security-policy": csp,
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer",
      ...(identity ? { "set-cookie": identity.setCookie } : {}),
    };

    if (role === "presenter") {
      // The deck exactly as uploaded. The same URL answers a presenter (by cookie) and
      // anyone else differently, and the page holds the presenter grant: never cached.
      const body = injectBootstrap(withLegal(s.html, "presenter"), boot);
      const headers = { ...base, "cache-control": NO_STORE, vary: "Cookie, Accept-Encoding" };
      metrics.pageResponses.inc({ role, encoding: gzip ? "gzip" : "identity" });
      if (!gzip) return new Response(body, { headers });
      return new Response(gzipSync(body, { level: 6 }), { headers: { ...headers, "content-encoding": "gzip" } });
    }

    // A viewer: the audience copy, compressed once per session. The browser keeps it and
    // asks again on every load (a reload, the QR scanned again, the phone back from
    // another app); while it still holds this viewer's page, the answer is a 304. The
    // validator covers everything the page holds for this viewer, participant id
    // included, so a browser whose cookie changed gets a fresh page. Every check above
    // (session, grant, expiry) runs first: an ended talk is a 403, never a stored copy.
    // No `Vary: Cookie`: the first load comes without the cookie it sets, so the browser
    // would treat the first reload as a different response and not ask with its validator.
    // Free sessions carry the provenance badge in the audience copy; paid (white-label)
    // sessions and the presenter never do. The legal row, when configured, is on both.
    s.audience ??= preparePage(audienceHtml(withLegal(s.html, "viewer")));
    const page = s.audience;
    const etag = pageEtag(page, boot, csp);
    const headers = { ...base, "cache-control": "private, no-cache", etag, vary: "Accept-Encoding" };
    if (notModified(req.headers.get("if-none-match"), etag)) {
      metrics.pageResponses.inc({ role, encoding: "not_modified" });
      const unchanged: Record<string, string> = { ...headers };
      delete unchanged["content-type"];
      return new Response(null, { status: 304, headers: unchanged });
    }
    metrics.pageResponses.inc({ role, encoding: gzip ? "gzip" : "identity" });
    if (!gzip) return new Response(page.text(boot), { headers });
    return new Response(page.gzip(boot), { headers: { ...headers, "content-encoding": "gzip" } });
  };

  // HTTP dispatcher, a closure (keeps access to sessions/cfg/cordoned), wrapped in a SERVER span
  // by the Bun.serve `fetch` below. Returns a Response, or undefined for a successful WebSocket
  // upgrade (Bun's hold-the-socket signal). The two fat routes live in their own closures above;
  // the small infra/control + connect routes stay inline.
  const handleFetch = async (req: Request, srv: Bun.Server<WSData>): Promise<Response | undefined> => {
    const url = new URL(req.url);
    const { pathname } = url;

    if (pathname === "/healthz") return new Response("ok");

    // --- fleet stats: this pod's live load, for control-plane placement. ---
    // Account-gated, the per-pod Ingress makes it publicly reachable.
    if (pathname === "/stats") {
      const account = matchAccount(cfg.accountTokens, bearer(req));
      if (!account) return json({ error: "unauthorized" }, 401);
      // Sessions closing for a restart are this pod's no longer: the control plane places
      // them elsewhere.
      // `audience`: each of the caller's sessions with an audience so far, its count now
      // and its peak, which the control plane records as the session's peak audience.
      const audience: Array<{ id: string; n: number; peak: number }> = [];
      for (const s of sessions.values()) {
        if (s.account === account && !s.closing && s.count.peak > 0) audience.push({ id: s.id, n: s.count.n, peak: s.count.peak });
      }
      return json({ ok: true, sessions: liveCount(), cordoned, startedAt, ...(opts.holder ? { holder: opts.holder } : {}), audience });
    }

    // --- Prometheus metrics: this pod's logical state. Account-gated like /stats, so
    // the bearer keeps it off the public surface; Alloy scrapes it on the pod network. ---
    if (pathname === "/metrics") {
      if (!matchAccount(cfg.accountTokens, bearer(req))) return new Response("unauthorized", { status: 401 });
      return new Response(metrics.registry.render(), {
        headers: { "content-type": "text/plain; version=0.0.4; charset=utf-8" },
      });
    }

    // --- drain control: cordon/uncordon this pod (reconciler only). Cordoned →
    // refuse NEW sessions; existing run to completion. `{ "cordoned": false }` lifts it. ---
    if (pathname === "/cordon" && req.method === "POST") {
      if (!matchAccount(cfg.accountTokens, bearer(req))) return json({ error: "unauthorized" }, 401);
      const body = (await req.json().catch(() => ({}))) as { cordoned?: boolean };
      cordoned = body.cordoned !== false;
      return json({ ok: true, cordoned });
    }

    // --- control API: create / end a session. ---
    if (pathname === "/api/sessions" && req.method === "POST") return handleCreateSession(req);
    // `x-session-epoch` (hosted) names the placement that supersedes this one: a
    // request for an epoch not above ours is late and must not drop the current
    // placement. `?reason=moved` (another pod took over) stores nothing and closes
    // sockets with `moved`; otherwise the session ended: final state, then `ended`.
    const del = pathname.match(/^\/api\/sessions\/([^/]+)$/);
    // How many are connected to a session, the most at once, its cap, and when it ends.
    if (del && req.method === "GET") {
      const account = matchAccount(cfg.accountTokens, bearer(req));
      if (!account) return json({ error: "unauthorized" }, 401);
      const s = sessions.get(del[1]!);
      if (!s || s.account !== account || s.closing) return json({ error: "not found" }, 404);
      return json({
        audience: s.count.n,
        peak: s.count.peak,
        ...(s.audienceCap !== undefined ? { cap: s.audienceCap } : {}),
        expiresAt: s.createdAt + s.ttlMs,
      });
    }
    if (del && req.method === "DELETE") {
      const account = matchAccount(cfg.accountTokens, bearer(req));
      if (!account) return json({ error: "unauthorized" }, 401);
      const s = sessions.get(del[1]!);
      if (!s || s.account !== account) return json({ error: "not found" }, 404);
      const by = Number(req.headers.get("x-session-epoch") ?? "");
      if (s.state && Number.isSafeInteger(by) && by <= s.state.epoch) return json({ error: "stale request" }, 409);
      await dropSession(s, url.searchParams.get("reason") === "moved" ? "moved" : "ended");
      return new Response(null, { status: 204 });
    }

    // --- WebSocket sync: audience/presenter connect. ---
    const sync = pathname.match(/^\/sync\/([^/]+)$/);
    if (sync) {
      const s = sessions.get(sync[1]!);
      const relRole = s ? resolveRole(s, url.searchParams.get("t"), Date.now()) : null;
      if (!s || !relRole) {
        metrics.grantDenials.inc();
        return new Response("forbidden", { status: 403 });
      }
      // viewer → audience (write-scope enforced when the session opted in);
      // presenter + runner are trusted writers.
      const role: PeerRole = relRole === "viewer" ? "audience" : "presenter";
      // A browser cannot read the body of a refused upgrade, so an old client is let
      // in and then closed with a code that tells it why.
      const negotiated = negotiateVersion(url.searchParams.get("v"), cfg.liveProtocol ?? LIVE_PROTOCOL);
      const version = negotiated.ok ? negotiated.version : 0;
      const data: WSData = {
        sessionId: s.id,
        peer: null,
        role,
        tooOld: !negotiated.ok,
        version,
        frames: 0,
        presenter: relRole === "presenter",
      };
      // Which Yjs client ids a viewer may write follows who it is across reconnects. A
      // current client takes a fresh id per connection and proves it is the same client
      // with the resume token it was given; an older one keeps its id and only has its
      // participant id, which is not secret (see the Hub).
      if (role === "audience") {
        if (version >= RESUME_SINCE) {
          // A token handed out here, or by the relay that held the session before (its
          // owner key came with the stored state), is taken back; anything else gets a
          // new one.
          const r = url.searchParams.get("r");
          const token = r && RESUME_TOKEN.test(r) && s.owners.has(ownerKey(r)) ? r : hex();
          data.resume = token;
          data.owner = ownerKey(token);
          s.owners.add(data.owner);
        } else {
          const p = url.searchParams.get("p");
          if (p) data.owner = `p:${p}`;
        }
      }
      return srv.upgrade(req, { data }) ? undefined : new Response("upgrade failed", { status: 400 });
    }

    // --- serve the deck in an opaque sandbox. ---
    const serve = pathname.match(/^\/s\/([^/]+)$/);
    if (serve) return serveDeck(req, url, serve[1]!);

    return new Response("not found", { status: 404 });
  };

  const server = Bun.serve<WSData>({
    port: opts.port ?? 0,
    hostname: opts.hostname ?? "0.0.0.0",
    // OSS-safe ingress tracing: gated by OTEL_EXPORTER_OTLP_ENDPOINT (a no-op with NO egress when
    // unset, a standalone/offline relay emits nothing). A SERVER span continuing the inbound W3C
    // traceparent so the relay JOINS the trace: control → relay (session create) and the audience
    // traefik → relay path. Infra/control paths (probes, scrapes, cordon) are not traced.
    fetch(req, srv) {
      const { pathname } = new URL(req.url);
      if (pathname === "/healthz" || pathname === "/stats" || pathname === "/metrics" || pathname === "/cordon") {
        return handleFetch(req, srv);
      }
      return withSpan(
        `relay ${req.method} ${tracePath(pathname)}`,
        ctxFromHeaders(req.headers),
        { "http.request.method": req.method, "url.path": pathname },
        () => handleFetch(req, srv),
        SpanKind.SERVER,
      );
    },
    websocket: {
      idleTimeout: 120,
      maxPayloadLength: cfg.maxFrameBytes,
      open(socket) {
        if (socket.data.tooOld) {
          metrics.protocolRejects.inc();
          socket.close(CLOSE.PROTOCOL_TOO_OLD, TOO_OLD_REASON);
          return;
        }
        const s = sessions.get(socket.data.sessionId);
        if (!s) {
          socket.close();
          return;
        }
        // being stored for a restart: come back in a moment, wherever it is placed next
        if (s.closing) {
          socket.close(CLOSE.RESTARTING, "restarting");
          return;
        }
        // The plan's audience cap (presenter and runner never count). Checked here, where
        // the count goes up, so a burst of joins cannot slip past it together. A browser
        // cannot read why an upgrade was refused, so the socket is let in and closed with
        // `full` before it joins anything: it gets no session state, and the client shows
        // that the session is full instead of retrying.
        // A second socket of a viewer already in (a page built before 0.4 opens two) is
        // the same person: it takes no new place.
        if (socket.data.role === "audience" && s.audienceCap !== undefined && !s.count.has(socket.data.owner) && s.count.n >= s.audienceCap) {
          metrics.audienceCapRejects.inc();
          socket.close(CLOSE.FULL, "full");
          return;
        }
        s.sockets.add(socket);
        if (socket.data.role === "audience") s.count.join(socket.data.owner);
        if (s.refusing && socket.data.presenter) notify(socket, { t: "refusing", reason: s.refusing.reason });
        metrics.wsOpens.inc({ role: socket.data.role });
        metrics.wsConnections.inc({ role: socket.data.role });
        // Before the session state: this relay acknowledges the client's writes. Only a
        // client that asked for protocol 4 or newer hears it, so older ones see nothing new.
        if (socket.data.version >= ACKS_SINCE) notify(socket, { t: "acks" });
        socket.data.peer = s.hub.join(
          (d) => {
            metrics.wsFrames.inc({ dir: "out" });
            metrics.wsBytes.inc({ dir: "out" }, d.byteLength);
            socket.send(d);
          },
          socket.data.role,
          {
            owner: socket.data.owner,
            claimSeeded: socket.data.version < RESUME_SINCE,
            onForeign() {
              metrics.audienceDrops.inc({ reason: "foreign", outcome: "removed" });
            },
            // A rate-limited update leaves the viewer's later ones stuck until it sends
            // its full state again: close so the client reconnects and resyncs.
            onDrop(reason, { tombstoned, fieldFull, roots, adds }) {
              const outcome = reason === "rate" ? "resync" : tombstoned ? "placeholder" : "muted";
              metrics.audienceDrops.inc({ reason, outcome });
              if (reason === "rate") {
                socket.close(CLOSE.DROPPED, "rate");
                return;
              }
              const said = reason === "full" ? "busy" : fieldFull ? "full" : "invalid";
              tellRefused(socket, said, { roots, adds }, s);
              if (said !== "invalid") setRefusing(s, said);
            },
            onAccept() {
              // a memory stop is over once a write gets through; a full field is not
              if (s.refusing?.reason === "busy") setRefusing(s, null);
            },
          },
        );
        if (socket.data.resume) notify(socket, { t: "resume", token: socket.data.resume });
        // after the session state, which stays the first frame on every connection
        if (socket.data.presenter) notify(socket, audienceNotice(s));
      },
      message(socket, msg) {
        if (typeof msg === "string") return;
        const bytes = new Uint8Array(msg as unknown as ArrayBufferLike);
        // Every binary frame counts, an oversized one too, so the client's numbers and
        // the relay's stay the same.
        const n = ++socket.data.frames;
        const peer = socket.data.peer;
        if (!peer) return;
        let outcome: ReturnType<Peer["recv"]> = "refused";
        if (bytes.byteLength <= cfg.maxFrameBytes) {
          metrics.wsFrames.inc({ dir: "in" });
          metrics.wsBytes.inc({ dir: "in" }, bytes.byteLength);
          outcome = peer.recv(bytes);
        }
        // One ack per processed frame, to the socket that sent it, carrying only its
        // own count: the write rate limit bounds them like the frames themselves.
        if (socket.data.version < ACKS_SINCE) return;
        const ack = ackNotice(n, outcome);
        if (ack) notify(socket, ack);
      },
      close(socket, code) {
        if (socket.data.resetTimer) clearTimeout(socket.data.resetTimer);
        socket.data.peer?.leave();
        metrics.wsCloses.inc({ role: socket.data.role, reason: closeReason(code) });
        metrics.wsConnections.dec({ role: socket.data.role });
        const s = sessions.get(socket.data.sessionId);
        if (s && s.sockets.delete(socket) && socket.data.role === "audience") s.count.leave(socket.data.owner);
      },
    },
  });

  let draining: Promise<void> | undefined;
  function drain(): Promise<void> {
    cordoned = true;
    draining ??= Promise.allSettled([...sessions.values()].map((s) => dropSession(s, "restarting", true))).then(
      () => undefined,
    );
    return draining;
  }

  const port = server.port ?? 0;
  return {
    port,
    baseUrl: opts.publicBaseUrl?.replace(/\/$/, "") ?? `http://${opts.hostname ?? "0.0.0.0"}:${port}`,
    sessions,
    stats: () => ({ snapshotFailures }),
    drain,
    async stop() {
      // Store every session's final state and AWAIT the writes before tearing down,
      // so a SIGTERM followed by process.exit cannot race the S3 PUTs. Clients get
      // `restarting` and reconnect to wherever the session is placed next.
      await drain();
      sessions.clear();
      server.stop(true);
    },
  };
}
