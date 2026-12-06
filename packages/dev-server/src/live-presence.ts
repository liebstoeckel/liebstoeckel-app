// How a `dev --live` folder shows in the deck's workspace: whose it is (the
// signed-in user the server named in its hello), a person or which agent runs
// it (the CLI's detection), the folder's name (never its path or this machine's
// name), and the slides behind the files the mirror last saw change here, for a
// while after the last change.

import type { Awareness } from "y-protocols/awareness";
import type { WorkerField } from "./sync.ts";

/** How long a changed file keeps its slides shown after the last change. */
export const SLIDE_HOLD_MS = 60_000;
/** How often held slides are looked at again. */
const TICK_MS = 5_000;

/** Who runs this folder's session, as the CLI detected it. */
export type FolderRunner = { agent: true; name: string } | { agent: false };

export interface FolderPresenceOptions {
  awareness: Awareness;
  /** The folder's name, already cut to a label (see `folderLabel`). */
  label: string;
  runner: FolderRunner;
  /** The slides behind changed deck-relative paths, from the folder's slide map. */
  slidesOf: (paths: string[]) => number[];
  now?: () => number;
  holdMs?: number;
}

export class FolderPresence {
  private user: { id?: string; name: string } | null = null;
  /** Changed paths and when they last changed. */
  private readonly recent = new Map<string, number>();
  private slides: number[] = [];
  private timer: ReturnType<typeof setInterval> | null = null;
  private readonly now: () => number;
  private readonly holdMs: number;

  constructor(private readonly opts: FolderPresenceOptions) {
    this.now = opts.now ?? Date.now;
    this.holdMs = opts.holdMs ?? SLIDE_HOLD_MS;
  }

  /** Who the folder's worker is; shows it. Call again when the server names someone else. */
  setUser(user: { id?: string; name: string }): void {
    this.user = user;
    this.publish();
  }

  /** The mirror sent a change of `path` from the folder. */
  changed(path: string): void {
    this.recent.set(path, this.now());
    this.refresh();
    if (!this.timer) {
      this.timer = setInterval(() => this.refresh(), TICK_MS);
      (this.timer as { unref?: () => void }).unref?.();
    }
  }

  /** Forget changes older than the hold, and show the slides of the rest. */
  refresh(): void {
    const cutoff = this.now() - this.holdMs;
    for (const [path, at] of this.recent) if (at <= cutoff) this.recent.delete(path);
    if (this.recent.size === 0 && this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    let slides: number[] = [];
    try {
      slides = this.recent.size > 0 ? this.opts.slidesOf([...this.recent.keys()]) : [];
    } catch {
      // The deck cannot be read just now (a half-written entry): no slides until it can.
    }
    if (slides.join() === this.slides.join()) return;
    this.slides = slides;
    this.publish();
  }

  /** The awareness state's `worker` field as it stands. */
  worker(): WorkerField {
    const r = this.opts.runner;
    return {
      kind: r.agent ? "agent" : "person",
      ...(r.agent ? { agent: r.name } : {}),
      where: "folder",
      ...(this.opts.label ? { label: this.opts.label } : {}),
      slides: this.slides,
    };
  }

  private publish(): void {
    if (!this.user) return;
    // `user.name` stays the person's plain name: older pages and mirrors show it as it is.
    this.opts.awareness.setLocalState({ user: this.user, worker: this.worker() });
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}
