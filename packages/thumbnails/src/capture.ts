import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { join } from "node:path";
import { chromium, type Page } from "playwright-core";
import { driverPage, launchCdpBrowser, type DriverBrowser, type DriverPage } from "./cdp";
import type { FrozenClock } from "./clock";
import type { PageBox } from "./page-size";
import {
  CAPTURE_EVENT,
  CAPTURE_FLAG,
  CAPTURE_READY,
  PRINT_FLAG,
  PRINT_READY,
  PRINT_SELECT_EVENT,
  SLIDE_COUNT,
} from "@liebstoeckel/engine/build/capture-protocol";
import type { ThumbnailManifest } from "@liebstoeckel/engine/build/thumbnails";

export type ThumbnailFormat = "webp" | "jpeg" | "png";

/** The exact `playwright-core` version this package resolves browsers through.
 *  `chromium.executablePath()` looks for one specific bundled revision, so any
 *  install must use the *matching* npm release. `doctor --install-chromium` pins
 *  `playwright@<this>`. An unpinned `playwright install` resolves to registry-latest
 *  and drops a newer revision into a different dir, which this version can't find
 *  (the install "succeeds" yet capture still reports no Chromium). */
export const playwrightCoreVersion: string = createRequire(import.meta.url)("playwright-core/package.json").version;

/** Thumbnail capture options, the slide driver's options plus the
 *  image-encoding policy specific to the thumbnail sink. Default width 640 ×
 *  scale 2 = 1280×720, the native authoring canvas, so the overview is never
 *  upscaled even on large/hi-dpi screens. Lower `width` to shrink a big deck. */
export interface CaptureOptions extends RenderDriveOptions {
  /** output image format (default "webp", ~half a JPEG, alpha, no extra deps) */
  format?: ThumbnailFormat;
  /** lossy quality 0-100 (ignored for png) */
  quality?: number;
}

// Bun's built-in image codec (Bun.Image), not yet in @types/bun, so typed here.
// Lets us transcode the browser's PNG screenshot to WebP natively (no `sharp`).
interface BunImageChain {
  webp(o?: { quality?: number }): BunImageChain;
  jpeg(o?: { quality?: number }): BunImageChain;
  png(): BunImageChain;
  dataurl(): Promise<string>;
}
type BunImageCtor = new (data: Uint8Array | ArrayBuffer) => BunImageChain;
const BunImage = (Bun as unknown as { Image: BunImageCtor }).Image;

/** Transcode a PNG screenshot to a `data:` URI in the requested format. */
function encodeDataUri(png: Uint8Array, format: ThumbnailFormat, quality: number): Promise<string> {
  const img = new BunImage(png);
  if (format === "png") return img.png().dataurl();
  if (format === "jpeg") return img.jpeg({ quality }).dataurl();
  return img.webp({ quality }).dataurl();
}

// Container-friendly flags. The full Chromium (not chrome-headless-shell, which
// SIGSEGVs in some sandboxes) launches cleanly without a GPU or a user
// namespace. The GPU thread must stay OUT of the browser process: when
// software-GL (SwiftShader/Vulkan) fails to initialize, which it does on some
// GPU-less VMs and kernels, an in-browser GPU thread turns that into a fatal
// CHECK (SIGTRAP at page creation), while a separate GPU process degrades to
// software compositing and rendering succeeds. That is why neither
// --single-process nor --in-process-gpu is used. --renderer-process-limit=1
// bounds the process count for constrained environments; Linux/mac only,
// Windows launches with the stock model it was verified with.
const DEFAULT_ARGS = [
  "--no-sandbox",
  "--disable-gpu",
  "--disable-dev-shm-usage",
  ...(process.platform === "win32" ? [] : ["--renderer-process-limit=1"]),
];

/** Parse the LIEBSTOECKEL_CHROMIUM_ARGS escape hatch: a whitespace-separated
 *  flag list that REPLACES the default launch args entirely (an append could
 *  never remove a default flag that breaks an environment). Returns null when
 *  unset or blank, so callers fall through to the defaults. */
export function parseChromiumArgs(value: string | undefined): string[] | null {
  const args = (value ?? "").split(/\s+/).filter(Boolean);
  return args.length > 0 ? args : null;
}

/** Case-insensitive env lookup. Windows env var names are case-insensitive and
 *  their canonical casing is mixed ("ProgramFiles(x86)", "LocalAppData"); a
 *  runtime's process.env proxy may or may not normalize that, and plain object
 *  copies of the env (spawn envs, tests) never do. Exact key wins, then the
 *  first case-insensitive match. */
function envLookup(env: Record<string, string | undefined>, name: string): string | undefined {
  if (env[name] !== undefined) return env[name];
  const lower = name.toLowerCase();
  for (const key of Object.keys(env)) {
    if (key.toLowerCase() === lower) return env[key];
  }
  return undefined;
}

/** The two preference tiers of well-known browser locations: Chrome/Chromium
 *  everywhere first, Edge (same engine, preinstalled on Windows) as the fallback
 *  of last resort. Pure (env-driven); the caller verifies existence on disk. */
function candidateTiers(env: Record<string, string | undefined>): { chrome: string[]; edge: string[] } {
  const chrome: string[] = [];
  const edge: string[] = [];
  // De-facto standard env vars other Chrome-driving tools honor.
  const puppeteer = envLookup(env, "PUPPETEER_EXECUTABLE_PATH");
  const chromePath = envLookup(env, "CHROME_PATH");
  if (puppeteer) chrome.push(puppeteer);
  if (chromePath) chrome.push(chromePath);
  // Puppeteer's install cache (`bunx puppeteer browsers install chrome`).
  const pcache = join(homedir(), ".cache", "puppeteer", "chrome");
  for (const sub of ["chrome-linux64/chrome", "chrome-win64/chrome.exe"]) {
    try {
      for (const p of new Bun.Glob(`*/${sub}`).scanSync({ cwd: pcache, absolute: true, onlyFiles: false })) chrome.push(p);
    } catch {
      // no cache dir / glob unsupported → skip
    }
  }
  // PATH binaries. The first names are Linux/BSD; "chrome"/"chromium" also match
  // a chrome.exe/chromium.exe a Windows user put on PATH (Bun.which honors PATHEXT).
  for (const bin of ["google-chrome", "google-chrome-stable", "chromium", "chromium-browser", "chrome"]) {
    const p = Bun.which(bin);
    if (p) chrome.push(p);
  }
  // macOS app bundles.
  chrome.push(
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
  );
  // Windows install roots. Chrome installs per-machine under ProgramFiles (64-bit)
  // or ProgramFiles(x86), and per-user under LocalAppData; ProgramW6432 covers the
  // 64-bit root when the process itself runs as 32-bit.
  const winRoots = ["PROGRAMFILES", "PROGRAMW6432", "PROGRAMFILES(X86)", "LOCALAPPDATA"]
    .map((name) => envLookup(env, name))
    .filter((base): base is string => !!base);
  for (const base of winRoots) chrome.push(join(base, "Google", "Chrome", "Application", "chrome.exe"));
  for (const base of winRoots) chrome.push(join(base, "Chromium", "Application", "chrome.exe"));
  for (const bin of ["microsoft-edge", "msedge"]) {
    const p = Bun.which(bin);
    if (p) edge.push(p);
  }
  for (const base of winRoots) edge.push(join(base, "Microsoft", "Edge", "Application", "msedge.exe"));
  return { chrome: [...new Set(chrome)], edge: [...new Set(edge)] };
}

/** Every well-known Chrome/Chromium/Edge location, in preference order, so a
 *  machine that already has a browser "just works" without LIEBSTOECKEL_CHROMIUM. */
export function systemChromiumCandidates(env: Record<string, string | undefined> = process.env): string[] {
  const tiers = candidateTiers(env);
  return [...tiers.chrome, ...tiers.edge];
}

/** Resolve a browser exe via the Windows registry "App Paths" key, the OS's own
 *  record of where an installer put the binary. Catches installs in nonstandard
 *  roots that the well-known-path probe misses. No-op off Windows. */
function windowsAppPath(exe: string): string | undefined {
  if (process.platform !== "win32") return undefined;
  for (const hive of ["HKCU", "HKLM"]) {
    try {
      const res = Bun.spawnSync(
        ["reg", "query", `${hive}\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\${exe}`, "/ve"],
        { stdout: "pipe", stderr: "ignore" },
      );
      if (res.exitCode !== 0) continue;
      const m = res.stdout.toString().match(/REG(?:_EXPAND)?_SZ\s+(.*\.exe)/i);
      const p = m?.[1]?.trim().replace(/^"(.*)"$/, "$1");
      if (p && existsSync(p)) return p;
    } catch {
      // reg.exe unavailable → skip
    }
  }
  return undefined;
}

/** First system Chrome/Chromium that exists on disk, or undefined. The registry
 *  probe sits between the Chrome-flavored path guesses and the Edge fallback so
 *  a nonstandard Chrome install still beats a standard Edge one. */
function detectSystemChromium(): string | undefined {
  const tiers = candidateTiers(process.env);
  for (const c of tiers.chrome) if (c && existsSync(c)) return c;
  const regChrome = windowsAppPath("chrome.exe");
  if (regChrome) return regChrome;
  for (const c of tiers.edge) if (c && existsSync(c)) return c;
  return windowsAppPath("msedge.exe");
}

const warnedExplicit = new Set<string>();

/** Normalize a user-supplied binary path: trim whitespace and strip one pair of
 *  surrounding quotes. Windows shells often hand over `set VAR="C:\Program
 *  Files\..."` with the quotes kept in the value, which then never exists on disk. */
export function normalizeBinaryPath(raw: string): string {
  const trimmed = raw.trim();
  const m = trimmed.match(/^"(.*)"$/) ?? trimmed.match(/^'(.*)'$/);
  return m ? m[1]! : trimmed;
}

/** Resolve a Chromium binary: explicit → $LIEBSTOECKEL_CHROMIUM → a system
 *  Chrome/Chromium → Playwright's. The first one that exists on disk wins. */
export function resolveChromium(opts: CaptureOptions = {}): string {
  const raw = opts.executablePath ?? process.env.LIEBSTOECKEL_CHROMIUM;
  const explicit = raw === undefined ? undefined : normalizeBinaryPath(raw);
  if (explicit && existsSync(explicit)) return explicit;
  if (explicit && !warnedExplicit.has(explicit)) {
    // A configured path that points nowhere is the silent killer of detection:
    // say so once, then keep going through the auto-detect chain best-effort.
    warnedExplicit.add(explicit);
    console.error(`[liebstoeckel] configured Chromium not found at ${explicit}, falling back to auto-detection`);
  }

  const system = detectSystemChromium();
  if (system) return system;

  // executablePath() returns a computed path even when the browser isn't
  // installed, verify the binary actually exists so hasChromium() stays honest
  // (otherwise capture is attempted where no browser exists, e.g. CI).
  let playwright: string | undefined;
  try {
    playwright = chromium.executablePath();
  } catch {
    playwright = undefined;
  }
  if (playwright && existsSync(playwright)) return playwright;

  throw new Error(
    "No Chromium found for slide capture. Run `liebstoeckel doctor --install-chromium`, " +
      "or set LIEBSTOECKEL_CHROMIUM to a Chrome/Chromium binary.",
  );
}

/** Adapt a playwright Page to the driver surface the slide drivers consume. */
function playwrightPage(page: Page): DriverPage {
  return driverPage({
    setContent: async (html, timeoutMs) => {
      await page.setContent(html, { waitUntil: "load", timeout: timeoutMs });
    },
    evaluate: (fn, arg) => page.evaluate(fn as (a: unknown) => never, arg),
    waitForFunction: async (fn, arg, timeoutMs) => {
      await page.waitForFunction(fn as (a: unknown) => unknown, arg, { timeout: timeoutMs });
    },
    screenshot: async (o) =>
      new Uint8Array(
        await page.screenshot({
          ...(o.type === "jpeg" ? { type: "jpeg" as const, quality: o.quality } : { type: "png" as const }),
          ...(o.clip ? { clip: o.clip } : {}),
          ...(o.omitBackground ? { omitBackground: true } : {}),
        }),
      ),
    emulateScreenMedia: () => page.emulateMedia({ media: "screen" }),
    pdf: async (o) =>
      new Uint8Array(
        await page.pdf({
          width: `${o.widthPx}px`,
          height: `${o.heightPx}px`,
          printBackground: true,
          margin: { top: "0", right: "0", bottom: "0", left: "0" },
          preferCSSPageSize: false,
        }),
      ),
  });
}

/** Launch the headless browser behind the right transport. Playwright's own
 *  transports both dead-end under Bun on Windows (its pipe launch needs stdio
 *  fds Bun does not deliver there, its WebSocket fallback needs the http
 *  upgrade Bun's client lacks), so Windows drives Chrome over raw CDP with
 *  Bun's native WebSocket instead. `LIEBSTOECKEL_CDP_DRIVER=1` forces the CDP
 *  transport on any platform (useful to exercise that path in tests/CI). */
async function launchDriverBrowser(opts: { executablePath?: string; launchArgs?: string[] }): Promise<DriverBrowser> {
  const executablePath = resolveChromium(opts);
  const args = opts.launchArgs ?? parseChromiumArgs(envLookup(process.env, "LIEBSTOECKEL_CHROMIUM_ARGS")) ?? DEFAULT_ARGS;
  if (process.platform === "win32" || process.env.LIEBSTOECKEL_CDP_DRIVER) {
    // Chrome >= 150 silently closes the --remote-debugging-port WebSocket when
    // the browser runs with --single-process (the pipe transport playwright
    // uses is unaffected), and an in-browser GPU thread crashes the browser
    // outright where software GL cannot initialize. Neither flag is in the
    // defaults anymore; strip them defensively from caller/env overrides.
    const cdpArgs = args.filter((a) => a !== "--single-process" && a !== "--no-zygote" && a !== "--in-process-gpu");
    return launchCdpBrowser(executablePath, cdpArgs);
  }
  const browser = await chromium.launch({ headless: true, executablePath, args });
  return {
    async newPage({ width, height, deviceScaleFactor }) {
      const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor });
      return playwrightPage(page);
    },
    close: () => browser.close(),
  };
}

/** Whether a Chromium is available for capture (cheap, resolves a path, no launch). */
export function hasChromium(opts: CaptureOptions = {}): boolean {
  try {
    resolveChromium(opts);
    return true;
  } catch {
    return false;
  }
}

/** Decide whether to capture thumbnails: on by default, opt out with
 *  `LIEBSTOECKEL_NO_THUMBS`, and skipped (not failed) when no Chromium is available.
 *  Pure, `env`/`chromium` are injectable for tests. */
export function thumbnailsEnabled(
  env: Record<string, string | undefined> = process.env,
  chromium = hasChromium(),
): { enabled: boolean; reason?: string } {
  if (env.LIEBSTOECKEL_NO_THUMBS) return { enabled: false, reason: "LIEBSTOECKEL_NO_THUMBS is set" };
  if (!chromium) {
    return { enabled: false, reason: "no Chromium (run `liebstoeckel doctor --install-chromium` or set LIEBSTOECKEL_CHROMIUM)" };
  }
  return { enabled: true };
}

/** Inject a static-mode flag as a classic (non-deferred) inline script so it runs
 *  before the deck's deferred module bundle boots → Present renders the matching
 *  static view (CaptureView / PrintView) instead of the live deck. */
export function injectFlag(html: string, global: string, value: unknown): string {
  const tag = `<script>window.${global}=${JSON.stringify(value)};</script>`;
  const head = html.match(/<head[^>]*>/i);
  if (head) return html.replace(head[0], head[0] + tag);
  const body = html.match(/<body[^>]*>/i);
  if (body) return html.replace(body[0], body[0] + tag);
  return tag + html;
}

const injectCaptureFlag = (html: string): string => injectFlag(html, CAPTURE_FLAG, { index: 0 });

/** Options for the sink-agnostic slide driver. The viewport/scale and
 *  the per-slide wait policy live here; what the rendered frame *becomes* (a
 *  data-URI thumbnail, a PNG file, a PDF page) is the caller's `onFrame`. */
export interface RenderDriveOptions {
  /** viewport width in CSS px (default 640). */
  width?: number;
  /** viewport height in CSS px (default 16:9 of width). */
  height?: number;
  /** device scale factor, renders at this multiple for crisp output (default 2). */
  scale?: number;
  /** explicit Chromium/Chrome binary; else $LIEBSTOECKEL_CHROMIUM, else Playwright's */
  executablePath?: string;
  /** override the launch flags (defaults are container-friendly) */
  launchArgs?: string[];
  /** extra settle time after a slide reports ready (late chart/font paints) */
  settleMs?: number;
  /** per-step timeout */
  timeoutMs?: number;
  /** 0-based slide indices to render, in order (default: every slide). Indices
   *  outside `[0, count)` are skipped. The capture protocol can jump to any
   *  index, so a subset is just a shorter list. */
  indices?: number[];
  /** Resolve the index list once the deck's slide count is known, for specs that
   *  are open-ended (e.g. "from slide 3 to the end"). Overrides `indices`. */
  selectIndices?(count: number): number[];
  /** progress callback: (nth-rendered, total-to-render). */
  onSlide?(index: number, total: number): void;
  /** Freeze the page's clock and randomness (see clock.ts), so the same deck draws the
   *  same pictures; the settle time is then the clock's, not real time. */
  clock?: FrozenClock;
}

export interface RenderDriveResult {
  /** total slides the deck reported (not necessarily how many were rendered). */
  count: number;
  /** intrinsic pixel size of each frame (`width*scale` × `height*scale`). */
  w: number;
  h: number;
}

/** True when no *finite* animation is still running. Infinite animations (an
 *  ambient backdrop drift) never settle, so they must not block a capture. */
const animationsSettled = () =>
  document.getAnimations().every((a) => {
    if (a.playState !== "running") return true;
    const end = a.effect?.getComputedTiming().endTime;
    return typeof end === "number" && !Number.isFinite(end);
  });

/** Make the just-painted frame screenshot-worthy:
 *  1. webfonts: `document.fonts.ready` re-pends while loads are in flight, so
 *     awaiting it per frame is meaningful (a deck's fonts are only requested
 *     once slide text mounts; an await before mount resolves vacuously);
 *  2. entrance animations: wait until every finite animation finished (bounded,
 *     a stuck animation degrades to the old fixed-settle behavior);
 *  3. the configured settle as a small buffer for late paints and JS-driven
 *     tweens that never register with the Web Animations API. */
async function settleFrame(page: DriverPage, settleMs: number, timeoutMs: number): Promise<void> {
  await page.evaluate(() => (document as unknown as { fonts?: { ready?: Promise<unknown> } }).fonts?.ready);
  try {
    await page.waitForFunction(animationsSettled, undefined, Math.min(timeoutMs, 5000));
  } catch {
    // proceed with whatever is on screen rather than failing the build
  }
  if (settleMs > 0) await page.waitForTimeout(settleMs);
}

/**
 * The one headless drive loop: launch a browser, load a built deck in
 * capture mode, wait for the slide-count handshake, then step through the
 * requested slide indices, calling `onFrame(index, page)` once each slide has
 * painted and settled (fonts live, finite animations finished). Sink-agnostic:
 * the callback decides what a frame becomes. Both `captureThumbnails` and
 * `exportDeck` ride on this. The deck must render `Present`/`CaptureView`.
 * **Loud**, throws if no Chromium / never enters capture.
 */
export async function renderDeckSlides(
  html: string,
  opts: RenderDriveOptions,
  onFrame: (index: number, page: DriverPage) => Promise<void>,
): Promise<RenderDriveResult> {
  const width = opts.width ?? 640;
  const height = opts.height ?? Math.round((width * 9) / 16);
  const scale = opts.scale ?? 2;
  const settleMs = opts.settleMs ?? 250;
  const timeout = opts.timeoutMs ?? 15000;

  const browser = await launchDriverBrowser(opts);
  try {
    const page = await browser.newPage({ width, height, deviceScaleFactor: scale });
    if (opts.clock) await page.freezeClock(opts.clock);
    await page.setContent(injectCaptureFlag(html), timeout);
    try {
      await page.waitForFunction((key) => (window as unknown as Record<string, unknown>)[key as string] != null, SLIDE_COUNT, timeout);
    } catch {
      throw new Error("deck never entered capture mode, ensure it renders <Present> (no __LIEBSTOECKEL_SLIDE_COUNT__)");
    }
    const count = (await page.evaluate((key) => (window as unknown as Record<string, unknown>)[key], SLIDE_COUNT)) as number;

    // Resolve which slides to render: a count-aware resolver (open-ended specs)
    // wins, else an explicit list, else every slide, always clamped to real slides.
    const requested = opts.selectIndices
      ? opts.selectIndices(count)
      : (opts.indices ?? Array.from({ length: count }, (_, i) => i));
    const indices = requested.filter((i) => Number.isInteger(i) && i >= 0 && i < count);

    for (let n = 0; n < indices.length; n++) {
      const i = indices[n]!;
      opts.onSlide?.(n, indices.length);
      // tell CaptureView to render slide i; it flips CAPTURE_READY to i when painted
      await page.evaluate(
        ([evt, idx]) => window.dispatchEvent(new CustomEvent(evt as string, { detail: idx })),
        [CAPTURE_EVENT, i] as const,
      );
      await page.waitForFunction(
        ([key, idx]) => (window as unknown as Record<string, unknown>)[key as string] === idx,
        [CAPTURE_READY, i] as const,
        timeout,
      );
      await settleFrame(page, settleMs, timeout);
      await onFrame(i, page);
    }
    return { count, w: Math.round(width * scale), h: Math.round(height * scale) };
  } finally {
    await browser.close();
  }
}

/** Render a built single-file deck in a headless browser and screenshot each slide
 *  as a data-URI (WebP by default, via Bun.Image). Returns a thumbnails manifest
 *  (embed it with `embedThumbnails`). The deck must use `Present`/`CaptureView`. */
export async function captureThumbnails(html: string, opts: CaptureOptions = {}): Promise<ThumbnailManifest> {
  const format = opts.format ?? "webp";
  const quality = opts.quality ?? 80;

  const thumbs: Record<number, string> = {};
  const { w, h } = await renderDeckSlides(html, opts, async (i, page) => {
    // PNG (lossless) from the browser → transcode natively to the target format
    const png = await page.screenshot({ type: "png" });
    thumbs[i] = await encodeDataUri(png, format, quality);
  });
  return { v: 1, w, h, thumbs };
}

/** Options for the vector-PDF driver. The logical page is the authoring canvas
 *  (STAGE_W×STAGE_H, 1280×720), selectable text, vector output, no raster. */
export interface PrintDriveOptions {
  /** logical page width in CSS px (default 1280, the authoring canvas). */
  pageWidth?: number;
  /** logical page height in CSS px (default 16:9 of pageWidth). */
  pageHeight?: number;
  /** Paper page (A4, Letter, ...) in CSS px with the margin the slide keeps
   *  clear: the slide is fitted and centered on a white page of this size.
   *  Takes precedence over pageWidth/pageHeight. Omit for canvas-sized pages. */
  page?: PageBox;
  /** explicit Chromium/Chrome binary; else $LIEBSTOECKEL_CHROMIUM, else Playwright's */
  executablePath?: string;
  /** override the launch flags (defaults are container-friendly) */
  launchArgs?: string[];
  /** settle time after the print selection paints (lets entrance motion finish).
   *  More generous than capture's per-slide settle, every slide animates at once. */
  settleMs?: number;
  /** per-step timeout */
  timeoutMs?: number;
  /** resolve the 0-based slide indices once the count is known (open-ended specs). */
  selectIndices?(count: number): number[];
}

export interface PrintDriveResult {
  /** the produced PDF bytes. */
  pdf: Uint8Array;
  /** total slides the deck reported. */
  count: number;
  /** number of slides laid out (pages in the PDF). */
  pages: number;
}

/**
 * Render a built deck through `PrintView` and produce a **single, text-preserving**
 * PDF: every selected slide is stacked one-per-page in the DOM, so one
 * `page.pdf()` yields a multi-page vector PDF with selectable text. `emulateMedia`
 * keeps the deck's *screen* styles (not print CSS). **Loud**, throws if no Chromium.
 */
export async function printDeckPdf(html: string, opts: PrintDriveOptions = {}): Promise<PrintDriveResult> {
  const pageWidth = opts.page?.width ?? opts.pageWidth ?? 1280;
  const pageHeight = opts.page?.height ?? opts.pageHeight ?? Math.round((pageWidth * 9) / 16);
  const settleMs = opts.settleMs ?? 700;
  const timeout = opts.timeoutMs ?? 30000;

  const browser = await launchDriverBrowser(opts);
  try {
    const page = await browser.newPage({ width: Math.ceil(pageWidth), height: Math.ceil(pageHeight) });
    // print with the deck's screen styling, not print-media CSS
    await page.emulateScreenMedia();
    await page.setContent(injectFlag(html, PRINT_FLAG, opts.page ? { page: opts.page } : {}), timeout);
    try {
      await page.waitForFunction((key) => (window as unknown as Record<string, unknown>)[key as string] != null, SLIDE_COUNT, timeout);
    } catch {
      throw new Error("deck never entered print mode, ensure it renders <Present> (no __LIEBSTOECKEL_SLIDE_COUNT__)");
    }
    const count = (await page.evaluate((key) => (window as unknown as Record<string, unknown>)[key], SLIDE_COUNT)) as number;

    const requested = opts.selectIndices ? opts.selectIndices(count) : Array.from({ length: count }, (_, i) => i);
    const indices = requested.filter((i) => Number.isInteger(i) && i >= 0 && i < count);

    // Hand PrintView the selection + a token it echoes into PRINT_READY once painted.
    const token = 1;
    await page.evaluate(
      ([evt, payload]) => window.dispatchEvent(new CustomEvent(evt as string, { detail: payload })),
      [PRINT_SELECT_EVENT, { indices, token }] as const,
    );
    await page.waitForFunction(
      ([key, tok]) => (window as unknown as Record<string, unknown>)[key as string] === tok,
      [PRINT_READY, token] as const,
      timeout,
    );
    await settleFrame(page, settleMs, timeout);

    const pdf = await page.pdf({ widthPx: pageWidth, heightPx: pageHeight });
    return { pdf, count, pages: indices.length };
  } finally {
    await browser.close();
  }
}
