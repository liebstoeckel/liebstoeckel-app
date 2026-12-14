// Cloud credentials, shared by the cloud commands (login/push/orgs/brand) and the
// registry transport (`@org`). Kept in its own module so `add.ts` and `cloud.ts`
// can both read creds without an import cycle.
import { mkdir } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { CliError } from "./output";

export const CONFIG_DIR = join(homedir(), ".config", "liebstoeckel");
export const CONFIG_FILE = join(CONFIG_DIR, "credentials.json");

export interface Creds {
  api: string;
  token: string;
  /** Default organization slug for push/brand/@org; omitted = personal. */
  org?: string;
}

export async function loadCreds(): Promise<Creds | null> {
  try {
    return JSON.parse(await Bun.file(CONFIG_FILE).text()) as Creds;
  } catch {
    return null;
  }
}

export async function saveCreds(c: Creds): Promise<void> {
  await mkdir(CONFIG_DIR, { recursive: true });
  await Bun.write(CONFIG_FILE, JSON.stringify(c, null, 2));
  // Best-effort lock-down of the token file.
  await Bun.$`chmod 600 ${CONFIG_FILE}`.quiet().catch(() => {});
}

/** Uniform cloud org-targeting: an explicit `--org <slug>` wins, else
 *  the given default (a recorded workspace, else the stored `creds.org`), else
 *  undefined (= the personal workspace, the server's no-`x-org-slug` default).
 *  Here beside the credentials so the dev server's live mirror shares it without
 *  loading the cloud commands. */
export function resolveOrg(args: { org?: string }, defaultOrg?: string): string | undefined {
  return args.org ?? defaultOrg;
}

// ---- where the sign-in may go ---------------------------------------------------------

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

/** What named a server a command was asked to talk to. Each is checked against the
 *  stored sign-in and none of them is ever followed on its own: a committed
 *  package.json, a sync state and a pasted link can all be written by someone else. */
export type ServerNamedBy = "--api" | "link" | "package.json" | "sync state";

const NAMES: Record<ServerNamedBy, { names: string; deckIs: string; insecureHint?: string; mismatchHint?: (origin: string) => string }> = {
  "--api": { names: "--api names the server", deckIs: "--api names" },
  link: { names: "the link names the server", deckIs: "the deck is on" },
  "package.json": {
    names: "package.json names the server",
    deckIs: "this folder's deck is on",
    insecureHint: 'set "liebstoeckel": { "server": "https://<app-host>" } in package.json',
  },
  "sync state": {
    names: "this folder's sync state (.liebstoeckel/sync.json) names the server",
    deckIs: "this folder's sync state (.liebstoeckel/sync.json) is for",
    insecureHint: "delete .liebstoeckel/sync.json and run `liebstoeckel pull` again",
    mismatchHint: (origin) =>
      `to follow this deck on ${origin}, sign in there: liebstoeckel login --api ${origin}; if the folder was copied from someone else, delete .liebstoeckel/sync.json`,
  },
};

/**
 * Check one server a command was asked to use before anything signed is sent: the
 * stored sign-in (one server, one token) only ever goes to the server it was made
 * for. Throws `insecure_server` for a server that is not https (outside this
 * machine), `server_mismatch` when it is on another origin than the sign-in.
 */
export function checkServer(server: string, namedBy: ServerNamedBy, signedInApi: string): void {
  const how = NAMES[namedBy];
  const origin = serverOrigin(server);
  if (!origin) {
    throw new CliError(`${how.names} ${server}, which is not https; the sign-in is only sent over https (or to localhost)`, {
      code: "insecure_server",
      ...(how.insecureHint ? { hint: how.insecureHint } : {}),
      details: { server },
    });
  }
  let signedIn: string | null = null;
  try {
    signedIn = new URL(signedInApi).origin;
  } catch {
    // no usable sign-in: a mismatch like any other
  }
  if (origin !== signedIn) {
    throw new CliError(`${how.deckIs} ${origin}, but you are signed in to ${signedIn ?? signedInApi}; your sign-in is never sent to another server`, {
      code: "server_mismatch",
      hint: how.mismatchHint?.(origin) ?? `liebstoeckel login --api ${origin}`,
      details: { server: origin, signedIn: signedIn ?? signedInApi },
    });
  }
}

/**
 * The one answer to "where may the stored token go": the server the sign-in was
 * made for, and nowhere else. Every server a command was asked to use (`--api`, a
 * link, the folder's package.json, its sync state) must be on that origin, else the
 * command stops before sending anything (`checkServer`). A stored sign-in that is
 * not https (outside this machine) is refused too: sign in again.
 */
export function signedInApi(creds: Creds, named: Partial<Record<ServerNamedBy, string | null | undefined>> = {}): string {
  const api = creds.api.replace(/\/+$/, "");
  if (!serverOrigin(api)) {
    throw new CliError(`you are signed in to ${api}, which is not https; the sign-in is only sent over https (or to localhost)`, {
      code: "insecure_server",
      hint: "liebstoeckel login --api https://<app-host>",
      details: { server: api },
    });
  }
  for (const [by, server] of Object.entries(named) as Array<[ServerNamedBy, string | null | undefined]>) {
    if (server) checkServer(server, by, api);
  }
  return api;
}
