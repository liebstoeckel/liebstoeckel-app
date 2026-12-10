// A minimal Chrome DevTools Protocol driver for the headless capture loop.
//
// Why this exists: under Bun, playwright-core cannot reach Chrome on Windows.
// Its default launch transport hands the browser two extra stdio pipes (fds 3/4),
// which Bun's child_process does not deliver on Windows, and its fallback
// (connectOverCDP) upgrades an HTTP request to a WebSocket through a bundled
// copy of the `ws` package, which needs the http-upgrade support Bun's client
// lacks. Both time out. Bun's *native* WebSocket connects to Chrome fine, so on
// Windows we launch Chrome ourselves with a DevTools port and speak raw CDP
// over that socket. The surface is only what the slide drivers use.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { advanceClock, CLOCK_GLOBAL, clockScript, type FrozenClock } from "./clock";

/** A screenshot of the viewport, or of a part of it (`clip`, in CSS pixels; the picture
 *  is at the page's device scale), on the page's ground or a transparent one. */
export interface ScreenshotOptions {
  type: "png" | "jpeg";
  quality?: number;
  clip?: { x: number; y: number; width: number; height: number };
  /** No page ground: what nothing draws stays transparent (PNG only). */
  omitBackground?: boolean;
}

/** What each transport implements: the page as the browser gives it. */
export interface RawPage {
  setContent(html: string, timeoutMs: number): Promise<void>;
  evaluate<A, R>(fn: (arg: A) => R, arg?: A): Promise<Awaited<R>>;
  waitForFunction<A>(fn: (arg: A) => unknown, arg: A, timeoutMs: number): Promise<void>;
  screenshot(opts: ScreenshotOptions): Promise<Uint8Array>;
  emulateScreenMedia(): Promise<void>;
  pdf(opts: { widthPx: number; heightPx: number }): Promise<Uint8Array>;
}

/** The slice of a page the slide drivers need; implemented by the playwright
 *  adapter and the CDP driver below, both through `driverPage`. */
export interface DriverPage {
  setContent(html: string, timeoutMs: number): Promise<void>;
  /** Evaluate a self-contained function in the page (serialized for CDP, so it
   *  must not close over outer variables; pass data via `arg`). */
  evaluate<A, R>(fn: (arg: A) => R, arg?: A): Promise<Awaited<R>>;
  /** Wait until `fn` is true in the page. On a frozen clock the page's clock is moved on
   *  a frame at a time between polls, and only once the page has been quiet. */
  waitForFunction<A>(fn: (arg: A) => unknown, arg: A, timeoutMs: number): Promise<void>;
  /** Wait `ms`: real time, or on a frozen clock the page's clock moved on by `ms`. */
  waitForTimeout(ms: number): Promise<void>;
  screenshot(opts: ScreenshotOptions): Promise<Uint8Array>;
  emulateScreenMedia(): Promise<void>;
  pdf(opts: { widthPx: number; heightPx: number }): Promise<Uint8Array>;
  /** A classic script that runs first in every page `setContent` loads from now on. */
  addInitScript(source: string): Promise<void>;
  /** Freeze the clock of every page `setContent` loads from now on (see clock.ts): time
   *  and animation frames move only by `advance`, randomness is seeded. */
  freezeClock(clock: FrozenClock): Promise<void>;
  /** Move a frozen clock on by `ms` (a no-op on a page whose clock is not frozen). */
  advance(ms: number): Promise<void>;
}

/** Put scripts first in a page's head (or before its body, or before everything). */
function withInitScripts(html: string, scripts: readonly string[]): string {
  if (!scripts.length) return html;
  // `</script` inside a script would end it early; nothing a caller passes needs it.
  const tag = scripts.map((s) => `<script>${s.replace(/<\/script/gi, "<\\/script")}</script>`).join("");
  const head = html.match(/<head[^>]*>/i);
  if (head) return html.replace(head[0], head[0] + tag);
  const body = html.match(/<body[^>]*>/i);
  if (body) return html.replace(body[0], body[0] + tag);
  return tag + html;
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** A transport's page with init scripts and the frozen clock on top. */
export function driverPage(raw: RawPage): DriverPage {
  const scripts: string[] = [];
  let frozen = false;
  const advance = async (ms: number) => {
    if (frozen) await raw.evaluate(advanceClock, { ms, global: CLOCK_GLOBAL });
  };
  return {
    setContent: (html, timeoutMs) => raw.setContent(withInitScripts(html, scripts), timeoutMs),
    evaluate: (fn, arg) => raw.evaluate(fn, arg),
    async waitForFunction(fn, arg, timeoutMs) {
      if (!frozen) return raw.waitForFunction(fn, arg, timeoutMs);
      // Polled from here (an in-page poll waits for animation frames, which only move
      // when the clock does). The clock moves on one frame only after the page has stayed
      // false over a few real polls, so work the browser does in real time (a render
      // scheduled on a message, a font decoding) lands on the same frame every run.
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        for (let q = 0; q < 3; q++) {
          if (await raw.evaluate(fn, arg)) return;
          await sleep(15);
        }
        await advance(16);
      }
      throw new Error(`waitForFunction timed out after ${timeoutMs}ms`);
    },
    waitForTimeout: (ms) => (frozen ? advance(ms) : sleep(ms)),
    screenshot: (o) => raw.screenshot(o),
    emulateScreenMedia: () => raw.emulateScreenMedia(),
    pdf: (o) => raw.pdf(o),
    async addInitScript(source) {
      scripts.push(source);
    },
    async freezeClock(clock) {
      if (frozen) return;
      frozen = true;
      scripts.unshift(clockScript(clock));
    },
    advance,
  };
}

export interface DriverBrowser {
  newPage(opts: { width: number; height: number; deviceScaleFactor?: number }): Promise<DriverPage>;
  close(): Promise<void>;
}

interface CdpResponse {
  id?: number;
  method?: string;
  params?: unknown;
  result?: unknown;
  error?: { message: string };
}

/** One JSON-RPC connection to a single CDP page target. */
class CdpConnection {
  private nextId = 1;
  private pending = new Map<number, { resolve(v: unknown): void; reject(e: Error): void }>();
  private eventListeners = new Map<string, Set<(params: unknown) => void>>();
  private closed = false;

  private constructor(private ws: WebSocket) {
    ws.onmessage = (ev) => {
      const msg = JSON.parse(String(ev.data)) as CdpResponse;
      if (msg.id !== undefined) {
        const p = this.pending.get(msg.id);
        if (!p) return;
        this.pending.delete(msg.id);
        if (msg.error) p.reject(new Error(`${msg.error.message}`));
        else p.resolve(msg.result);
      } else if (msg.method) {
        for (const cb of this.eventListeners.get(msg.method) ?? []) cb(msg.params);
      }
    };
    ws.onclose = () => {
      this.closed = true;
      for (const { reject } of this.pending.values()) reject(new Error("CDP connection closed"));
      this.pending.clear();
    };
  }

  static connect(url: string, timeoutMs = 20000): Promise<CdpConnection> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(url);
      const t = setTimeout(() => reject(new Error(`CDP WebSocket connect timed out (${url})`)), timeoutMs);
      ws.onopen = () => {
        clearTimeout(t);
        resolve(new CdpConnection(ws));
      };
      ws.onerror = () => {
        clearTimeout(t);
        reject(new Error(`CDP WebSocket connect failed (${url})`));
      };
    });
  }

  send<T = unknown>(method: string, params?: unknown): Promise<T> {
    // A send after the socket closed would register a pending entry that can
    // never settle (Bun's WebSocket drops writes on a CLOSED socket silently),
    // hanging the drive loop forever if Chrome crashes mid-capture.
    if (this.closed || this.ws.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error(`CDP connection closed (before ${method})`));
    }
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  on(method: string, cb: (params: unknown) => void): () => void {
    let set = this.eventListeners.get(method);
    if (!set) this.eventListeners.set(method, (set = new Set()));
    set.add(cb);
    return () => set.delete(cb);
  }

  /** Resolve on the next occurrence of `method`, reject after `timeoutMs`. */
  once(method: string, timeoutMs: number): Promise<unknown> {
    return new Promise((resolve, reject) => {
      const off = this.on(method, (params) => {
        clearTimeout(t);
        off();
        resolve(params);
      });
      const t = setTimeout(() => {
        off();
        reject(new Error(`timed out waiting for ${method}`));
      }, timeoutMs);
    });
  }

  close(): void {
    try {
      this.ws.close();
    } catch {
      // already closed
    }
  }
}

/** Serialize a self-contained function + argument into one CDP expression. */
function callExpression(fn: (arg: never) => unknown, arg?: unknown): string {
  return `(${fn.toString()})(${arg === undefined ? "" : JSON.stringify(arg)})`;
}

const b64ToBytes = (b64: string): Uint8Array => new Uint8Array(Buffer.from(b64, "base64"));

class CdpPage implements RawPage {
  constructor(private cdp: CdpConnection) {}

  async setContent(html: string, timeoutMs: number): Promise<void> {
    // Mirror playwright's setContent: document.write fires a real load event
    // once all deferred module scripts ran (Page.setDocumentContent does not).
    const loaded = this.cdp.once("Page.loadEventFired", timeoutMs);
    await this.rawEvaluate(
      `((html) => { document.open(); document.write(html); document.close(); })(${JSON.stringify(html)})`,
    );
    await loaded;
  }

  private async rawEvaluate(expression: string): Promise<unknown> {
    const res = await this.cdp.send<{
      result: { value?: unknown };
      exceptionDetails?: { text: string; exception?: { description?: string } };
    }>("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    if (res.exceptionDetails) {
      throw new Error(res.exceptionDetails.exception?.description ?? res.exceptionDetails.text);
    }
    return res.result.value;
  }

  evaluate<A, R>(fn: (arg: A) => R, arg?: A): Promise<Awaited<R>> {
    return this.rawEvaluate(callExpression(fn, arg)) as Promise<Awaited<R>>;
  }

  async waitForFunction<A>(fn: (arg: A) => unknown, arg: A, timeoutMs: number): Promise<void> {
    const expr = callExpression(fn, arg);
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (await this.rawEvaluate(expr)) return;
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error(`waitForFunction timed out after ${timeoutMs}ms`);
  }

  async screenshot(opts: ScreenshotOptions): Promise<Uint8Array> {
    // A transparent ground for this one picture: the page's default background is
    // overridden while it is taken, as playwright's omitBackground does.
    if (opts.omitBackground) await this.cdp.send("Emulation.setDefaultBackgroundColorOverride", { color: { r: 0, g: 0, b: 0, a: 0 } });
    try {
      const res = await this.cdp.send<{ data: string }>("Page.captureScreenshot", {
        format: opts.type,
        ...(opts.type === "jpeg" && opts.quality !== undefined ? { quality: opts.quality } : {}),
        ...(opts.clip ? { clip: { ...opts.clip, scale: 1 } } : {}),
      });
      return b64ToBytes(res.data);
    } finally {
      if (opts.omitBackground) await this.cdp.send("Emulation.setDefaultBackgroundColorOverride", {});
    }
  }

  async emulateScreenMedia(): Promise<void> {
    await this.cdp.send("Emulation.setEmulatedMedia", { media: "screen" });
  }

  async pdf(opts: { widthPx: number; heightPx: number }): Promise<Uint8Array> {
    // CDP paper sizes are inches at 96 CSS px/in.
    const res = await this.cdp.send<{ data: string }>("Page.printToPDF", {
      paperWidth: opts.widthPx / 96,
      paperHeight: opts.heightPx / 96,
      marginTop: 0,
      marginBottom: 0,
      marginLeft: 0,
      marginRight: 0,
      printBackground: true,
      preferCSSPageSize: false,
    });
    return b64ToBytes(res.data);
  }
}

/** Flags for a Chrome we spawn ourselves. Close to what playwright passes, so
 *  captures render the same through either transport (srgb, hidden scrollbars:
 *  Windows' classic scrollbars would otherwise consume layout width). */
const CDP_LAUNCH_ARGS = [
  "--headless",
  "--hide-scrollbars",
  "--mute-audio",
  "--no-first-run",
  "--no-default-browser-check",
  "--disable-extensions",
  "--disable-background-networking",
  "--disable-component-update",
  "--force-color-profile=srgb",
  "--remote-debugging-port=0",
];

/** Launch `executablePath` with a DevTools port and attach to its initial page
 *  target over Bun's native WebSocket. */
export async function launchCdpBrowser(executablePath: string, extraArgs: string[]): Promise<DriverBrowser> {
  const userDataDir = mkdtempSync(join(tmpdir(), "liebstoeckel-cdp-"));
  const proc = Bun.spawn(
    [executablePath, ...CDP_LAUNCH_ARGS, ...extraArgs, `--user-data-dir=${userDataDir}`, "about:blank"],
    { stdout: "ignore", stderr: "ignore" },
  );

  const cleanup = () => {
    try {
      proc.kill();
    } catch {
      // already exited
    }
    try {
      rmSync(userDataDir, { recursive: true, force: true });
    } catch {
      // Windows can briefly hold locks; the OS temp dir is self-cleaning
    }
  };

  try {
    // Chrome writes the ephemeral port to <profile>/DevToolsActivePort on boot.
    let port = 0;
    const deadline = Date.now() + 30000;
    while (!port && Date.now() < deadline) {
      if (proc.exitCode !== null) throw new Error(`Chromium exited with code ${proc.exitCode} before DevTools came up`);
      try {
        port = parseInt(readFileSync(join(userDataDir, "DevToolsActivePort"), "utf8").split("\n")[0] ?? "", 10) || 0;
      } catch {
        await new Promise((r) => setTimeout(r, 100));
      }
    }
    if (!port) throw new Error("Chromium did not expose a DevTools port within 30s");

    const list = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()) as Array<{
      type: string;
      webSocketDebuggerUrl?: string;
    }>;
    const target = list.find((t) => t.type === "page" && t.webSocketDebuggerUrl);
    if (!target?.webSocketDebuggerUrl) throw new Error("no page target on the DevTools endpoint");
    const cdp = await CdpConnection.connect(target.webSocketDebuggerUrl);

    return {
      async newPage({ width, height, deviceScaleFactor }) {
        await cdp.send("Page.enable");
        await cdp.send("Emulation.setDeviceMetricsOverride", {
          width,
          height,
          deviceScaleFactor: deviceScaleFactor ?? 1,
          mobile: false,
        });
        return driverPage(new CdpPage(cdp));
      },
      async close() {
        cdp.close();
        cleanup();
      },
    };
  } catch (e) {
    cleanup();
    throw e;
  }
}
