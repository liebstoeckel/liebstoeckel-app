// The CLI's machine-output contract for the commands this package gives the CLI (`export`).
// The CLI's own module holds the same contract, but this package sits below the CLI and
// cannot import it, so the contract is restated here and a test in the CLI pins the two to
// the same shapes. In JSON mode stdout carries exactly one JSON document, success or
// failure; prose, progress and warnings go to stderr. A failure is always
//   { "ok": false, "error": "<sentence>", "code": "<stable id>", "hint"?: "<next step>" }
// Exit codes: 0 success, 1 failure, 2 usage error (unknown option, bad argument).

/** JSON when asked (`--json`), or when stdout is not a terminal (an agent or a pipe),
 *  unless `--no-json` asked for prose. */
export const wantsJson = (flag: boolean | undefined, isTTY: boolean | undefined = process.stdout.isTTY): boolean => flag ?? !isTTY;

/** A failure reported on purpose: a sentence, a stable code, an optional next step, and
 *  the exit code (2 = usage). */
export class CliError extends Error {
  readonly code: string;
  readonly hint?: string;
  readonly exit: 1 | 2;
  constructor(message: string, opts: { code: string; hint?: string; exit?: 1 | 2 }) {
    super(message);
    this.name = "CliError";
    this.code = opts.code;
    this.hint = opts.hint;
    this.exit = opts.exit ?? 1;
  }
}

/** A usage mistake (missing or invalid argument): exit 2, code `usage`. */
export const usageError = (message: string, hint?: string): CliError => new CliError(message, { code: "usage", hint, exit: 2 });

export interface ErrorDoc {
  ok: false;
  error: string;
  code: string;
  hint?: string;
}

export function errorDoc(err: unknown): ErrorDoc {
  if (err instanceof CliError) return { ok: false, error: err.message, code: err.code, ...(err.hint ? { hint: err.hint } : {}) };
  return { ok: false, error: err instanceof Error ? err.message : String(err), code: "failed" };
}

/** Report a failure in the active mode and exit: the error document on stdout in JSON
 *  mode, `✕ message` (and the hint) on stderr otherwise. */
export function fail(json: boolean, err: unknown): never {
  const doc = errorDoc(err);
  if (json) console.log(JSON.stringify(doc));
  else {
    console.error(`✕ ${doc.error}`);
    if (doc.hint) console.error(`  ${doc.hint}`);
  }
  process.exit(err instanceof CliError ? err.exit : 1);
}

/** Run `fn` with console.log sent to stderr, for library code that prints progress while
 *  a JSON command must keep stdout for its one document. */
export async function withLogToStderr<T>(json: boolean, fn: () => Promise<T>): Promise<T> {
  if (!json) return fn();
  const realLog = console.log;
  console.log = (...a: unknown[]) => console.error(...a);
  try {
    return await fn();
  } finally {
    console.log = realLog;
  }
}
