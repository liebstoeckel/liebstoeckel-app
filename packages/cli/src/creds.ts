// Cloud credentials, shared by the cloud commands (login/push/orgs/brand) and the
// registry transport (`@org`). Kept in its own module so `add.ts` and `cloud.ts`
// can both read creds without an import cycle.
import { mkdir } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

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
