import { type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type ReactNode, type RefObject, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import "@fontsource-variable/schibsted-grotesk";
import "@fontsource-variable/jetbrains-mono";
import type { AnnotationEntry, DevTransport } from "../drawer/bridge";
import { SIZES, TONES } from "../src/edit/plan";
import { placeBar, type BarPlacement } from "../src/edit/place";
import { MAX_FIGURE, figureHint } from "../src/edit/figure";
import type { EditBox } from "../src/edit/messages";
import { command, commandView, runCommand, shortcutSheet, type CommandId } from "../src/edit/commands";
import { slideMenu, type MenuSection } from "../src/edit/menu";
import { isMac, keyLabel } from "../src/edit/keys";
import type { EditHost, EditView } from "./edit-host";
import type { DevSidebarProps, FrameEvents, OverlayMode, SlideInfo } from "./types";
import "./sidebar.css";

// The authoring sidebar: a left column beside the deck frame, the way slide
// decks have always put their slide list. Plain React on plain CSS so the
// same component renders in the CLI's local shell page and inside the hosted
// dashboard; it never touches the deck's DOM (that is the in-frame bridge's
// job) and only speaks the transport and the frame-bridge contracts.

// ---------------------------------------------------------------- shell

export interface DevShellProps {
  sidebar: ReactNode;
  children: ReactNode;
  /** Below this width the sidebar overlays the frame instead of pushing it. */
  narrowBelow?: number;
  className?: string;
}

export function DevShell({ sidebar, children, narrowBelow = 860, className }: DevShellProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [narrow, setNarrow] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => setNarrow((entry?.contentRect.width ?? Infinity) < narrowBelow));
    ro.observe(el);
    return () => ro.disconnect();
  }, [narrowBelow]);
  return (
    <div ref={ref} className={`lst-shell ${className ?? ""}`} data-narrow={String(narrow)}>
      {sidebar}
      <div className="lst-frame">{children}</div>
    </div>
  );
}

// ---------------------------------------------------------------- icons

// One stroke vocabulary (16px grid, 1.5px stroke) so the panel reads as a
// single tool; emoji render differently per OS and get read aloud.
function Icon({ d, label }: { d: string; label?: string }) {
  return (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden={label ? undefined : true} role={label ? "img" : undefined}>
      {label && <title>{label}</title>}
      <path d={d} />
    </svg>
  );
}

const ICONS = {
  pen: "M11.5 2.5l2 2L5 13H3v-2l8.5-8.5zM10 4l2 2",
  plus: "M8 3v10M3 8h10",
  comment: "M2.5 3.5h11v7h-6l-3 2.5v-2.5h-2z",
  send: "M14 2L2 6.5l5.5 2L9.5 14 14 2zM14 2L7.5 8.5",
  undo: "M6 4L2.5 7.5 6 11M2.5 7.5H10a3 3 0 010 6H8",
  close: "M4 4l8 8M12 4l-8 8",
  chevronLeft: "M10 3L5 8l5 5",
  chevronRight: "M6 3l5 5-5 5",
  text: "M3 3.5h10M8 3.5v9.5M6 13h4",
} as const;

// ---------------------------------------------------------------- state

interface DevState {
  entries: Record<string, AnnotationEntry>;
  agentPolling: boolean;
  /** An agent holds a batch and is working on it. */
  agentBusy: boolean;
  loaded: boolean;
  /** The server no longer accepts this page's token (it restarted); only a reload helps. */
  stale: boolean;
}

const STALE_HINT = "Dev server stopped: this page reloads by itself once it is back";
/** How often a stale page asks whether the server came back. */
const RESTART_PROBE_MS = 1000;

function useDevState(transport: DevTransport, toast: (text: string) => void) {
  const [state, setState] = useState<DevState>({ entries: {}, agentPolling: false, agentBusy: false, loaded: false, stale: false });
  const [failedBatch, setFailedBatch] = useState<string | null>(null);
  const markStale = useCallback(() => {
    setState((s) => (s.stale ? s : { ...s, agentPolling: false, agentBusy: false, stale: true }));
    toast(STALE_HINT);
  }, [toast]);

  // A restarted server mints a new token, so nothing this page holds can talk
  // to it: the only recovery is a fresh load. Probe with the old token until
  // it is refused (a 401 means a new server answers; a network error means no
  // server yet; a 200 means the old one is still flushing its exit), then reload.
  useEffect(() => {
    if (!state.stale) return;
    let active = true;
    const probe = async () => {
      while (active) {
        try {
          await transport.getState();
        } catch (err) {
          if ((err as { status?: unknown })?.status === 401) {
            window.location.reload();
            return;
          }
        }
        await new Promise((r) => setTimeout(r, RESTART_PROBE_MS));
      }
    };
    void probe();
    return () => {
      active = false;
    };
  }, [state.stale, transport]);
  const refresh = useCallback(async () => {
    try {
      const s = await transport.getState();
      setState((prev) => ({ ...prev, entries: s.annotations, agentPolling: s.agentPolling, agentBusy: Boolean(s.agentBusy), loaded: true }));
    } catch (err) {
      // A 401 is the one failure that never heals: the token in this page is
      // from a server that is gone. Anything else is transient; the next
      // event refreshes.
      if ((err as { status?: unknown })?.status === 401) markStale();
    }
  }, [transport, markStale]);

  useEffect(() => {
    void refresh();
    return transport.subscribe((msg) => {
      switch (msg.type) {
        case "connected":
        case "agent_polling":
          setState((s) => ({
            ...s,
            agentPolling: Boolean(msg.agentPolling ?? msg.connected ?? false),
            agentBusy: Boolean(msg.agentBusy ?? msg.busy ?? false),
          }));
          break;
        case "batch_dispatched":
          // A newer batch supersedes a failed one as the revert target; keeping
          // the stale id would make Revert restore the older snapshot and wipe
          // this batch's work with it.
          setFailedBatch(null);
          toast(msg.agentPolling ? "Sent to agent" : "Staged for the next agent session");
          void refresh();
          break;
        case "batch_resolved": {
          setFailedBatch(null);
          const applied = (msg.applied as string[])?.length ?? 0;
          const notes = (msg.notes as string[]) ?? [];
          toast(`Agent applied ${applied} annotation(s)${notes.length ? `: ${notes[0]}` : ""}`);
          void refresh();
          break;
        }
        case "batch_failed":
          toast(`Agent error: ${String(msg.message ?? "unknown")}${msg.revertable ? " (Revert puts the deck back)" : ""}`);
          if (msg.revertable && typeof msg.batchId === "string") setFailedBatch(msg.batchId);
          void refresh();
          break;
        case "batch_reverted": {
          // Restoring a snapshot also undoes every batch applied after it; the
          // server reopens those entries too and names the batches here.
          const reopened = Array.isArray(msg.reopenedBatches) ? (msg.reopenedBatches as string[]) : [];
          const later = reopened.filter((b) => b !== msg.batchId).length;
          toast(later > 0 ? `Batch reverted (with ${later} later batch${later === 1 ? "" : "es"} it had built on)` : "Batch reverted");
          setFailedBatch(null);
          if (reopened.length > 0) {
            const set = new Set(reopened);
            setState((s) => {
              const entries = { ...s.entries };
              for (const [id, e] of Object.entries(entries)) {
                if (e.batchId && set.has(e.batchId)) entries[id] = { ...e, status: "open", batchId: null };
              }
              return { ...s, entries };
            });
          }
          void refresh();
          break;
        }
        case "annotation_updated":
          void refresh();
          break;
        case "stream_closed":
          markStale();
          break;
        case "exit":
          // The stream is closed for good on our side; only a reload reconnects.
          markStale();
          break;
      }
    });
  }, [transport, refresh, toast, markStale]);

  return { ...state, failedBatch, refresh };
}

const BUSY_SEND_HINT = "An agent is applying a batch; send the next one once it replies";
const STAGED_SEND_HINT = "A batch is staged for the next agent; send the next one once it was picked up and answered";

function useToast(): [string | null, (text: string) => void] {
  const [text, setText] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const toast = useCallback((t: string) => {
    setText(t);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setText(null), 3200);
  }, []);
  useEffect(() => () => clearTimeout(timer.current), []);
  return [text, toast];
}

// ---------------------------------------------------------------- sidebar

export function DevSidebar(props: DevSidebarProps) {
  const { transport, bridge, onFrame, slides, initialSlide = 0 } = props;
  const [toastText, toast] = useToast();
  const dev = useDevState(transport, toast);
  const [collapsedState, setCollapsedState] = useState(false);
  const collapsed = props.collapsed ?? collapsedState;
  const setCollapsed = (next: boolean) => {
    setCollapsedState(next);
    props.onCollapsedChange?.(next);
  };

  const [frame, setFrame] = useState<FrameEvents>({
    slide: initialSlide,
    mode: "off",
    draft: { strokes: [], comments: [] },
  });
  useEffect(() => onFrame((event) => setFrame((f) => ({ ...f, ...event }))), [onFrame]);

  // Escape leaves draw/comment mode from anywhere in the sidebar.
  const asideRef = useRef<HTMLElement>(null);
  useEffect(() => {
    const el = asideRef.current;
    if (!el) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && frame.mode !== "off") bridge.setMode("off");
    };
    el.addEventListener("keydown", onKey);
    return () => el.removeEventListener("keydown", onKey);
  }, [bridge, frame.mode]);

  const entries = useMemo(
    () =>
      Object.values(dev.entries)
        .filter((e) => e.status !== "dismissed")
        .sort((a, b) => b.createdAt - a.createdAt),
    [dev.entries],
  );
  const openCount = entries.filter((e) => e.status === "open").length;
  // Slide requests still waiting: ghost rows in the list at the index they will take.
  const requests = useMemo(
    () => entries.filter((e) => e.kind === "add-slide" && (e.status === "open" || e.status === "dispatched")),
    [entries],
  );
  const perSlide = useMemo(() => {
    const map = new Map<number, { open: number; applied: number }>();
    for (const e of entries) {
      if (e.kind === "add-slide") continue;
      const cur = map.get(e.slide.index) ?? { open: 0, applied: 0 };
      if (e.status === "open" || e.status === "dispatched") cur.open += 1;
      if (e.status === "applied") cur.applied += 1;
      map.set(e.slide.index, cur);
    }
    return map;
  }, [entries]);
  const lastAppliedBatch = useMemo(() => {
    const applied = entries.filter((e) => e.status === "applied" && e.batchId).sort((a, b) => b.updatedAt - a.updatedAt);
    // A batch the agent gave up on keeps its snapshot; its entries are open
    // again, so it is tracked from the failure event rather than the store.
    return dev.failedBatch ?? applied[0]?.batchId ?? null;
  }, [entries, dev.failedBatch]);

  const draftCount = frame.draft.strokes.length + frame.draft.comments.length;

  // When a slide request turns applied, land the user on the new slide. The
  // first load seeds the set silently: requests applied in an earlier session
  // must not yank the deck to their slides on every page open.
  // The jump waits until the slide list actually has the new slide: the agent's
  // reply lands before hot reload has rebuilt the entry, and a goto past the
  // end would be clamped to the old last slide and never retried.
  const seenApplied = useRef<Set<string> | null>(null);
  useEffect(() => {
    if (!dev.loaded) return;
    const appliedRequests = entries.filter((e) => e.kind === "add-slide" && e.status === "applied");
    if (!seenApplied.current) {
      seenApplied.current = new Set(appliedRequests.map((e) => e.id));
      return;
    }
    for (const e of appliedRequests) {
      if (seenApplied.current.has(e.id)) continue;
      if (slides.length <= e.slide.index) continue;
      seenApplied.current.add(e.id);
      bridge.goto(e.slide.index);
    }
  }, [entries, slides, dev.loaded, bridge]);

  // Insert affordance state: the `after` index being described, or null.
  const [insertAfter, setInsertAfter] = useState<number | null>(null);
  async function addSlide(after: number, description: string): Promise<void> {
    const text = description.trim();
    if (!text) return;
    try {
      await transport.saveAnnotation({ kind: "add-slide", request: { after, description: text }, slideIndex: after + 1, comments: [], strokes: [] });
      setInsertAfter(null);
      toast("Slide request saved: send it to the agent");
      void dev.refresh();
    } catch (err) {
      toast(`Could not save: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  const setMode = (next: OverlayMode) => {
    // Drawing and editing text are two different clicks on the slide: one at a time.
    props.edit?.setOn(false);
    bridge.setMode(frame.mode === next ? "off" : next);
  };

  async function save(): Promise<void> {
    if (draftCount === 0) {
      toast("Nothing to save yet: draw or comment first");
      return;
    }
    try {
      const id = await bridge.saveDraft();
      toast(id ? "Annotation saved" : "Nothing to save");
      void dev.refresh();
    } catch (err) {
      toast(`Save failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  async function send(): Promise<void> {
    try {
      const result = await transport.dispatch();
      if (!result.agentPolling) toast("Staged: no agent is polling; run `liebstoeckel dev poll`");
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      toast(
        message === "nothing_to_dispatch"
          ? "No open annotations to send"
          : message === "agent_busy"
            ? BUSY_SEND_HINT
            : message === "batch_pending"
              ? STAGED_SEND_HINT
              : `Send failed: ${message}`,
      );
    }
  }

  async function revert(): Promise<void> {
    if (!lastAppliedBatch) return;
    try {
      await transport.revert(lastAppliedBatch);
      void dev.refresh();
    } catch (err) {
      toast(`Revert failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  async function dismiss(id: string): Promise<void> {
    try {
      await transport.setStatus(id, "dismissed");
      void dev.refresh();
    } catch (err) {
      toast(`Dismiss failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  // Three states, in priority: working on a batch, waiting for one, nobody there.
  const presence = dev.stale ? "server stopped, waiting" : dev.agentBusy ? "agent working" : dev.agentPolling ? "agent polling" : "agent offline";
  // A batch snapshots the whole source tree as it is at dispatch, so a second
  // batch sent while an agent is mid-edit would freeze its half-done work as
  // the state Revert returns to, and one sent while a batch is merely staged
  // (no agent yet) would snapshot before that batch's edits, so reverting it
  // later would wipe them too. One batch in flight at a time, claimed or not:
  // dispatched entries in the store are the sign of one.
  const staged = entries.some((e) => e.status === "dispatched");
  const canSend = openCount > 0 && !dev.agentBusy && !staged;
  const sendTitle = dev.agentBusy ? BUSY_SEND_HINT : staged ? STAGED_SEND_HINT : "Send to agent";
  const dotState = dev.agentBusy ? "busy" : dev.agentPolling ? "on" : "off";

  return (
    <aside ref={asideRef} className="lst-sidebar" data-collapsed={String(collapsed)} aria-label="liebstoeckel dev">
      <header className="lst-hdr">
        <button
          type="button"
          className="lst-icon-btn"
          title={collapsed ? "Expand sidebar" : "Collapse sidebar"}
          aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
          aria-expanded={!collapsed}
          onClick={() => setCollapsed(!collapsed)}
        >
          <Icon d={collapsed ? ICONS.chevronRight : ICONS.chevronLeft} />
        </button>
        <div className="lst-hdr-text">
          <b>liebstoeckel dev</b>
          <span className="lst-agent">
            <span className="lst-dot" data-state={dotState} />
            {presence}
          </span>
        </div>
      </header>

      <div className="lst-rail" aria-hidden={!collapsed}>
        <span className="lst-dot" data-state={dotState} title={presence} />
        {openCount > 0 && <span className="lst-badge" title={`${openCount} open annotation(s)`}>{openCount}</span>}
        <button
          type="button"
          className="lst-icon-btn"
          title={sendTitle}
          aria-label="Send to agent"
          disabled={!canSend}
          onClick={() => void send()}
        >
          <Icon d={ICONS.send} />
        </button>
      </div>

      <div className="lst-body">
        <section className="lst-section" aria-labelledby="lst-h-slides">
          <h2 className="lst-section-hdr" id="lst-h-slides">
            <span>Slides</span>
            <span className="lst-count">{slides.length}</span>
          </h2>
          <SlideList
            slides={slides}
            current={frame.slide}
            perSlide={perSlide}
            requests={requests}
            insertAfter={insertAfter}
            onInsert={setInsertAfter}
            onAdd={addSlide}
            onGoto={(i) => bridge.goto(i)}
          />
        </section>

        <section className="lst-section" aria-labelledby="lst-h-annotate">
          <h2 className="lst-section-hdr" id="lst-h-annotate">
            <span>Annotate slide {frame.slide + 1}</span>
          </h2>
          <div className="lst-tools">
            <div className="lst-row" role="group" aria-label="Overlay mode">
              <button type="button" className="lst-btn" aria-pressed={frame.mode === "draw"} data-active={String(frame.mode === "draw")} onClick={() => setMode("draw")}>
                <Icon d={ICONS.pen} /> Draw
              </button>
              <button type="button" className="lst-btn" aria-pressed={frame.mode === "comment"} data-active={String(frame.mode === "comment")} onClick={() => setMode("comment")}>
                <Icon d={ICONS.comment} /> Comment
              </button>
            </div>
            <div className="lst-draft" data-empty={String(draftCount === 0)}>
              <span>
                {draftCount === 0
                  ? "No marks on this slide yet"
                  : `${frame.draft.strokes.length} stroke(s), ${frame.draft.comments.length} comment(s)`}
              </span>
              <span className="lst-row">
                <button type="button" className="lst-btn" disabled={draftCount === 0} onClick={() => bridge.clearDraft()}>
                  Clear
                </button>
                <button type="button" className="lst-btn" disabled={draftCount === 0} onClick={() => void save()}>
                  Save
                </button>
              </span>
            </div>
            <p className="lst-hint">Mark the slide, save, then send. The agent edits the source; hot reload shows it.</p>
          </div>
        </section>

        {props.edit && <EditSection host={props.edit} onOn={() => bridge.setMode("off")} />}

        <section className="lst-section" aria-labelledby="lst-h-entries">
          <h2 className="lst-section-hdr" id="lst-h-entries">
            <span>Annotations</span>
            <span className="lst-count">{openCount} open</span>
          </h2>
          {entries.length === 0 ? (
            <div className="lst-empty">{dev.stale ? STALE_HINT : dev.loaded ? "Nothing saved yet. Mark a slide above to start." : "Loading"}</div>
          ) : (
            <EntryList entries={entries.slice(0, 30)} onDismiss={(id) => void dismiss(id)} />
          )}
        </section>
      </div>

      <footer className="lst-footer">
        <button type="button" className="lst-btn" data-primary="true" disabled={!canSend} title={sendTitle} onClick={() => void send()}>
          Send to agent <Icon d={ICONS.send} />
        </button>
        <button
          type="button"
          className="lst-btn"
          disabled={!lastAppliedBatch || dev.agentBusy}
          title={dev.agentBusy ? "An agent is applying a batch; revert once it replies" : "Revert the last applied batch"}
          onClick={() => void revert()}
        >
          <Icon d={ICONS.undo} /> Revert
        </button>
      </footer>

      <div className="lst-toast" data-on={String(toastText !== null)} role="status" aria-live="polite">
        {toastText}
      </div>
    </aside>
  );
}

// ---------------------------------------------------------------- pieces

function SlideList({
  slides,
  current,
  perSlide,
  requests,
  insertAfter,
  onInsert,
  onAdd,
  onGoto,
}: {
  slides: SlideInfo[];
  current: number;
  perSlide: Map<number, { open: number; applied: number }>;
  requests: AnnotationEntry[];
  insertAfter: number | null;
  onInsert: (after: number | null) => void;
  onAdd: (after: number, description: string) => Promise<void>;
  onGoto: (index: number) => void;
}) {
  // Rows in display order: for each position, the pending requests queued
  // after the previous slide (in creation order, so adding "at the end" twice
  // chains them), then the insert affordance, then the slide itself; one more
  // ghost group and affordance after the last slide. The "+" always means
  // "here, below everything above it".
  const rows: ReactNode[] = [];
  const ghostsAfter = (after: number) =>
    requests
      .filter((r) => (r.request?.after ?? r.slide.index - 1) === after)
      .sort((a, b) => a.createdAt - b.createdAt)
      .map((r, k) => (
        <li key={`ghost-${r.id}`}>
          <div className="lst-slide lst-ghost" aria-label={`pending new slide: ${r.request?.description ?? ""}`}>
            <span className="lst-slide-num">{after + 2 + k}</span>
            <span className="lst-slide-name">{r.request?.description}</span>
            <span className="lst-chip" data-s={r.status}>
              {r.status === "dispatched" ? "working" : "new"}
            </span>
          </div>
        </li>
      ));
  const insert = (after: number) => (
    <li key={`insert-${after}`} className="lst-insert-row">
      {insertAfter === after ? (
        <InsertForm after={after} onCancel={() => onInsert(null)} onAdd={onAdd} />
      ) : (
        <button type="button" className="lst-insert" title={after < 0 ? "Add a slide first" : `Add a slide after slide ${after + 1}`} aria-label={after < 0 ? "Add a slide first" : `Add a slide after slide ${after + 1}`} onClick={() => onInsert(after)}>
          <span className="lst-insert-line" />
          <span className="lst-insert-plus">
            <Icon d={ICONS.plus} />
          </span>
          <span className="lst-insert-line" />
        </button>
      )}
    </li>
  );
  for (const slide of slides) {
    rows.push(...ghostsAfter(slide.index - 1));
    rows.push(insert(slide.index - 1));
    const counts = perSlide.get(slide.index);
    const name = slide.sourceFile ? slide.sourceFile.split("/").pop()! : "";
    const isCurrent = slide.index === current;
    rows.push(
      <li key={slide.index}>
        <button type="button" className="lst-slide" aria-current={isCurrent ? "true" : undefined} onClick={() => onGoto(slide.index)}>
          <span className="lst-slide-num">{slide.index + 1}</span>
          <span className="lst-slide-name">{name || <i>unresolved</i>}</span>
          <span className="lst-row">
            {counts?.open ? <span className="lst-badge" title={`${counts.open} open`}>{counts.open}</span> : null}
            {counts?.applied ? <span className="lst-badge" data-kind="applied" title={`${counts.applied} applied`}>{counts.applied}</span> : null}
          </span>
        </button>
      </li>,
    );
  }
  rows.push(...ghostsAfter(slides.length - 1));
  rows.push(insert(slides.length - 1));
  return <ol className="lst-slides">{rows}</ol>;
}

function InsertForm({ after, onCancel, onAdd }: { after: number; onCancel: () => void; onAdd: (after: number, description: string) => Promise<void> }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => ref.current?.focus(), []);
  const submit = async () => {
    if (!text.trim() || busy) return;
    setBusy(true);
    await onAdd(after, text);
    setBusy(false);
  };
  return (
    <form
      className="lst-insert-form"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <input
        ref={ref}
        className="lst-input"
        value={text}
        placeholder={after < 0 ? "New first slide: what should it show?" : `New slide after ${after + 1}: what should it show?`}
        aria-label="Describe the new slide"
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") onCancel();
        }}
      />
      <span className="lst-row">
        <button type="button" className="lst-btn" onClick={onCancel}>
          Cancel
        </button>
        <button type="submit" className="lst-btn" data-primary="true" disabled={!text.trim() || busy}>
          Add
        </button>
      </span>
    </form>
  );
}

function EntryList({ entries, onDismiss }: { entries: AnnotationEntry[]; onDismiss: (id: string) => void }) {
  return (
    <ul className="lst-entries">
      {entries.map((entry) => (
        <li key={entry.id} className="lst-entry" data-status={entry.status}>
          <div className="lst-meta">
            <span>
              {entry.kind === "add-slide"
                ? `new slide ${entry.slide.index + 1}${entry.request && entry.request.after >= 0 ? `, after ${entry.request.after + 1}` : ", first"}`
                : `slide ${entry.slide.index + 1}${entry.slide.sourceFile ? `, ${entry.slide.sourceFile.split("/").pop()}` : ""}`}
            </span>
            <span className="lst-chip" data-s={entry.status}>
              {entry.status}
            </span>
            {entry.status !== "dispatched" && (
              // An entry with the agent is locked until it replies: dismissing
              // it mid-batch would make the agent's reply fail or undo the
              // dismissal, and the server refuses it anyway.
              <button type="button" className="lst-x" title="Dismiss" aria-label="Dismiss annotation" onClick={() => onDismiss(entry.id)}>
                <Icon d={ICONS.close} />
              </button>
            )}
          </div>
          {entry.kind === "add-slide" && entry.request ? (
            <div className="lst-txt">{entry.request.description}</div>
          ) : (
            entry.comments.length > 0 && <div className="lst-txt">{entry.comments.map((c) => c.text).join("\n")}</div>
          )}
        </li>
      ))}
    </ul>
  );
}

// ---------------------------------------------------------------- edit by hand

/** The edit host's view, as React state. */
export function useEditView(host: EditHost | null | undefined): EditView | null {
  const [view, setView] = useState<EditView | null>(() => host?.view() ?? null);
  useEffect(() => {
    if (!host) return;
    setView(host.view());
    return host.subscribe(setView);
  }, [host]);
  return view;
}

/** The sidebar's Edit section: the mode, undo, and what happened. */
function EditSection({ host, onOn }: { host: EditHost; onOn: () => void }) {
  const v = useEditView(host);
  if (!v) return null;
  const status =
    v.notice?.text ??
    (v.saving === "saving"
      ? "Saving..."
      : v.saving === "saved"
        ? "Saved to the slide's file"
        : v.on
          ? v.session
            ? v.layoutPart
              ? `Enter to finish. Select words for bold, a link, a colour or a size. Drag the handle under the frame to move ${v.layoutPart.noun}; Esc to style all of it.`
              : "Enter to finish (in a bullet: a new bullet), Esc to stop."
            : v.layoutPart
              ? v.layoutPart.current.hidden
                ? `${v.layoutPart.noun.charAt(0).toUpperCase()}${v.layoutPart.noun.slice(1)} is hidden: it shows here, dimmed, only in Edit mode, and the slide closes up around it everywhere else. Show puts it back.`
                : v.layoutPart.figure && "text" in v.layoutPart.figure
                  ? `# ${v.layoutPart.figure.text} in the bar changes the number of ${v.layoutPart.noun}. Drag it to move it, pull a corner to resize it, arrow keys nudge (Shift: 10 px); the bar also sets its colour, size, bold, italic and alignment, or hides it. Esc to let go.`
                  : `Click its text again to type in it. Drag ${v.layoutPart.noun} to move it, pull a corner to resize it, arrow keys nudge (Shift: 10 px). The bar sets its colour, size, bold, italic and alignment, or hides it. Esc to let go.`
              : v.part === "block"
              ? "Click its text again to type in it. Drag to move, pull a corner to resize, arrow keys nudge (Shift: 10 px). Esc to let go."
              : v.part === "moves"
              ? "Drag to move, pull a corner to resize, arrow keys nudge (Shift: 10 px). Esc to let go."
              : v.part === "resizes"
                ? "Pull the corner to resize. The slide's layout places this part."
                : "Click a part of the slide to select it, then its text to change it."
          : "Change a slide's text in place, move and resize its parts. Each edit is a small change to its source.");
  return (
    <section className="lst-section" aria-labelledby="lst-h-edit">
      <h2 className="lst-section-hdr" id="lst-h-edit">
        <span>Edit text</span>
      </h2>
      <div className="lst-tools">
        <div className="lst-row" role="group" aria-label="Edit by hand">
          <button
            type="button"
            className="lst-btn"
            aria-pressed={v.on}
            data-active={String(v.on)}
            disabled={!v.ready}
            title={v.ready ? "Edit text on the slide (E)" : "Starts once the deck has loaded"}
            onClick={() => {
              if (!v.on) onOn();
              host.setOn(!v.on);
            }}
          >
            <Icon d={ICONS.text} /> Edit
          </button>
          <button type="button" className="lst-btn" disabled={!v.canUndo} onClick={() => host.undo()}>
            <Icon d={ICONS.undo} /> Undo
          </button>
        </div>
        <p className="lst-hint" role="status">
          {status}
          {v.notice?.typed && (
            <>
              {" "}
              <q>{v.notice.typed}</q>
            </>
          )}
        </p>
      </div>
    </section>
  );
}

const TONE_LABELS = TONES;
const SIZE_LABELS = SIZES;

/** The bar over the text being edited, inside the frame area. */
const ALIGN_LABELS = [
  { value: "start", label: "Left" },
  { value: "center", label: "Centre" },
  { value: "end", label: "Right" },
];

/** The whole-part controls for a part of a layout slide: colour and size (only
 *  without a text being edited, where they go on the selected words), alignment,
 *  and Reset. */
function DevPartTools({ host, v, withStyle }: { host: EditHost; v: EditView; withStyle: boolean }) {
  const p = v.layoutPart!;
  const reason = p.text ? undefined : "Colours, sizes and alignment go on its words: click a text inside it.";
  const c = p.current;
  const styled = c.moved || !!c.tone || !!c.size || !!c.align || c.bold || c.italic || c.hidden;
  const pick = (k: "tone" | "size" | "align") => (e: { target: { value: string } }) => host.partChange({ kind: "style", [k]: e.target.value === "-" ? null : e.target.value });
  return (
    <>
      {withStyle && p.text && (
        <>
          <button type="button" className="lst-btn" aria-pressed={c.bold} data-active={String(c.bold)} title={c.bold ? `Bold off for all of ${p.noun}` : `Bold, all of ${p.noun}`} onClick={() => host.partChange({ kind: "style", bold: !c.bold })}>
            <b>B</b>
          </button>
          <button type="button" className="lst-btn" aria-pressed={c.italic} data-active={String(c.italic)} title={c.italic ? `Italic off for all of ${p.noun}` : `Italic, all of ${p.noun}`} onClick={() => host.partChange({ kind: "style", italic: !c.italic })}>
            <i>I</i>
          </button>
        </>
      )}
      {withStyle && (
        <>
          <select className="lst-btn" aria-label={`Colour of ${p.noun}`} title={reason} disabled={!p.text} value={p.current.tone ?? ""} onChange={pick("tone")}>
            <option value="">Colour</option>
            {TONE_LABELS.map((t) => (
              <option key={t.value} value={t.value}>
                {t.label}
              </option>
            ))}
            <option value="-">As the slide sets it</option>
          </select>
          <select className="lst-btn" aria-label={`Size of ${p.noun}`} title={reason} disabled={!p.text} value={p.current.size ?? ""} onChange={pick("size")}>
            <option value="">Size</option>
            {SIZE_LABELS.map((x) => (
              <option key={x.value} value={x.value}>
                {x.label}
              </option>
            ))}
            <option value="-">As the slide sets it</option>
          </select>
        </>
      )}
      <select className="lst-btn" aria-label={`Align ${p.noun}`} title={reason} disabled={!p.text} value={p.current.align ?? ""} onChange={pick("align")}>
        <option value="">Align</option>
        {ALIGN_LABELS.map((x) => (
          <option key={x.value} value={x.value}>
            {x.label}
          </option>
        ))}
        <option value="-">As the slide sets it</option>
      </select>
      <button
        type="button"
        className="lst-btn"
        aria-pressed={c.hidden}
        data-active={String(c.hidden)}
        title={c.hidden ? `Show ${p.noun} on the slide again` : `Hide ${p.noun}: it stays in the slide and shows again with Show, here in Edit mode`}
        onClick={() => host.partChange({ kind: "hide", hidden: !c.hidden })}
      >
        {c.hidden ? "Show" : "Hide"}
      </button>
      <button type="button" className="lst-btn" disabled={!styled} title={styled ? `Put ${p.noun} back where the slide places it, as it looks there` : `Nothing to reset: ${p.noun} is as the slide places it.`} onClick={() => host.partChange({ kind: "reset" })}>
        Reset
      </button>
      {p.list && <DevListTools host={host} />}
    </>
  );
}

/** A list's item commands (add after, up, down, the other column, delete), run
 *  through the command registry as the keys run them. */
const LIST_TOOLS: ReadonlyArray<{ id: CommandId; label: string }> = [
  { id: "item.add", label: "+ Add" },
  { id: "item.up", label: "Up" },
  { id: "item.down", label: "Down" },
  { id: "item.otherColumn", label: "Other column" },
  { id: "item.delete", label: "Delete" },
];

function DevListTools({ host }: { host: EditHost }) {
  const s = host.state();
  const mac = isMac();
  return (
    <>
      {LIST_TOOLS.map((t) => {
        const c = commandView(t.id, s);
        // Delete on the part around a list only hides it, which Hide offers already.
        if (!c.shown || (t.id === "item.delete" && (s.list?.index === null || s.list?.piece))) return null;
        const key = command(t.id).keys[0];
        return (
          <button key={t.id} type="button" className="lst-btn" disabled={!!c.disabled} title={c.disabled ?? (key ? `${c.title} (${keyLabel(key, mac)})` : c.title)} data-command={t.id} onClick={() => void runCommand(t.id, host.state(), host.actions)}>
            {t.label}
          </button>
        );
      })}
    </>
  );
}

/** The bar's place in the frame area, beside `box` and off the slide's heading:
 *  measured before it paints, again when the area or the bar changes size, and on
 *  the side it is on while that side still fits. */
function usePlacedBar(box: EditBox, heading: EditBox | null): { ref: RefObject<HTMLDivElement | null>; style: CSSProperties } {
  const ref = useRef<HTMLDivElement | null>(null);
  const side = useRef<BarPlacement["side"] | null>(null);
  const [at, setAt] = useState<{ left: number; top: number } | null>(null);
  const [, setTick] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    const stage = el?.offsetParent;
    if (!el || !(stage instanceof HTMLElement)) return;
    const p = placeBar(box, { w: el.offsetWidth, h: el.offsetHeight }, { w: stage.clientWidth, h: stage.clientHeight }, heading, side.current);
    side.current = p.side;
    setAt((prev) => (prev && prev.left === p.left && prev.top === p.top ? prev : { left: p.left, top: p.top }));
  });
  useEffect(() => {
    const el = ref.current;
    const stage = el?.offsetParent;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => setTick((t) => t + 1));
    ro.observe(el);
    if (stage instanceof HTMLElement) ro.observe(stage);
    return () => ro.disconnect();
  }, []);
  return { ref, style: at ? { left: at.left, top: at.top } : { left: 0, top: 0, visibility: "hidden" } };
}

export function DevEditBar({ host }: { host: EditHost }) {
  const v = useEditView(host);
  // While a part is dragged on the slide, the bar steps aside so the pointer stays on the page.
  if (v?.dragging) return null;
  return <DevEditBarNow host={host} />;
}

function DevEditBarNow({ host }: { host: EditHost }) {
  const v = useEditView(host);
  if (!v?.on) return null;
  if (!v.session && v.layoutPart) return <DevPartBar host={host} v={v} />;
  if (!v.session) return null;
  return <DevTextBar host={host} v={v} />;
}

/** A big-number slide's figure: shown in the bar as the file states it; a click
 *  opens a field to type it as it should show, with what it will do under it. */
function DevFigureTool({ host, v }: { host: EditHost; v: EditView }) {
  const f = v.layoutPart!.figure!;
  const [value, setValue] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  if ("why" in f)
    return (
      <button type="button" className="lst-btn" disabled title={f.why}>
        Figure
      </button>
    );
  if (value === null)
    return (
      <button
        type="button"
        className="lst-btn"
        title="Change the figure"
        aria-label={`Figure: ${f.text}. Change it`}
        onClick={async () => {
          // The file may have changed on disk since the figure was selected: read it again.
          if (!(await host.refreshPart())) return;
          const now = host.view().layoutPart?.figure;
          if (now && "text" in now) {
            setValue(now.text);
            setError(null);
          }
        }}
      >
        # {f.text}
      </button>
    );
  const hint = figureHint(value);
  return (
    <form
      className="lst-figure"
      onSubmit={async (e) => {
        e.preventDefault();
        if (!hint.ok) return;
        if (value.trim() === f.text) return setValue(null);
        const why = await host.partChange({ kind: "figure", text: value });
        if (why) setError(why);
        else setValue(null);
      }}
    >
      <span className="lst-row">
        <input
          className="lst-input"
          autoFocus
          aria-label={`${v.layoutPart!.noun}, as it should show on the slide`}
          maxLength={MAX_FIGURE}
          value={value}
          onFocus={(e) => e.currentTarget.select()}
          onChange={(e) => (setValue(e.target.value), setError(null))}
          onKeyDown={(e) => e.key === "Escape" && (e.stopPropagation(), setValue(null))}
        />
        <button type="submit" className="lst-btn" disabled={!hint.ok}>
          Save
        </button>
      </span>
      <span className="lst-figure-hint" data-state={error || !hint.ok ? "error" : undefined} aria-live="polite">
        {error ? `${error}` : hint.words}
      </span>
    </form>
  );
}

function DevPartBar({ host, v }: { host: EditHost; v: EditView }) {
  const placed = usePlacedBar(v.layoutPart!.box, v.heading);
  return (
    <div
      ref={placed.ref}
      className="lst-editbar"
      role="toolbar"
      aria-label={`Change ${v.layoutPart!.noun}`}
      style={placed.style}
      onMouseDown={(e) => !(e.target instanceof HTMLSelectElement) && !(e.target instanceof HTMLInputElement) && e.preventDefault()}
    >
      {v.layoutPart!.figure && <DevFigureTool key={v.layoutPart!.name} host={host} v={v} />}
      <DevPartTools host={host} v={v} withStyle />
      <button type="button" className="lst-btn" disabled={!v.canUndo} onClick={() => host.undo()} aria-label="Undo your last edit">
        <Icon d={ICONS.undo} />
      </button>
    </div>
  );
}

function DevTextBar({ host, v }: { host: EditHost; v: EditView }) {
  const [link, setLink] = useState<string | null>(null);
  const { bar, box } = v.session!;
  const placed = usePlacedBar(box, v.layoutPart ? v.heading : null);
  const off = (on: boolean) => !bar.marks || (!bar.range && !on);
  const mark = (m: "bold" | "italic" | "strike") => host.format(bar.active[m] ? { unwrap: m } : { wrap: { kind: "format", format: m } });
  return (
    <div
      ref={placed.ref}
      className="lst-editbar"
      role="toolbar"
      aria-label="Format the text"
      style={placed.style}
      onMouseDown={(e) => {
        if (!(e.target instanceof HTMLInputElement) && !(e.target instanceof HTMLSelectElement)) e.preventDefault();
      }}
      title={bar.hint ?? undefined}
    >
      <button type="button" className="lst-btn" aria-pressed={bar.active.bold} data-active={String(bar.active.bold)} disabled={off(bar.active.bold)} onClick={() => mark("bold")}>
        <b>B</b>
      </button>
      <button type="button" className="lst-btn" aria-pressed={bar.active.italic} data-active={String(bar.active.italic)} disabled={off(bar.active.italic)} onClick={() => mark("italic")}>
        <i>I</i>
      </button>
      <button type="button" className="lst-btn" aria-pressed={bar.active.strike} data-active={String(bar.active.strike)} disabled={off(bar.active.strike)} onClick={() => mark("strike")}>
        <s>S</s>
      </button>
      {link === null ? (
        <button type="button" className="lst-btn" aria-pressed={bar.active.link} data-active={String(bar.active.link)} disabled={off(bar.active.link)} onClick={() => (bar.active.link ? host.format({ unwrap: "link" }) : setLink(""))}>
          Link
        </button>
      ) : (
        <form
          className="lst-row"
          onSubmit={(e) => {
            e.preventDefault();
            const t = link.trim();
            const href = /^[a-z][a-z0-9+.-]*:/i.test(t) ? t : `https://${t}`;
            if (t) host.format({ wrap: { kind: "link", href } });
            setLink(null);
          }}
        >
          <input className="lst-input" autoFocus aria-label="Link address" placeholder="liebstoeckel.app" value={link} onChange={(e) => setLink(e.target.value)} onKeyDown={(e) => e.key === "Escape" && setLink(null)} />
        </form>
      )}
      <select className="lst-btn" aria-label="Colour" disabled={!bar.marks} value={bar.active.tone ?? ""} onChange={(e) => e.target.value && host.format({ restyle: "tone", value: e.target.value })}>
        <option value="">Colour</option>
        {TONE_LABELS.map((t) => (
          <option key={t.value} value={t.value}>
            {t.label}
          </option>
        ))}
      </select>
      <select className="lst-btn" aria-label="Size" disabled={!bar.marks} value={bar.active.size ?? ""} onChange={(e) => e.target.value && host.format({ restyle: "size", value: e.target.value })}>
        <option value="">Size</option>
        {SIZE_LABELS.map((x) => (
          <option key={x.value} value={x.value}>
            {x.label}
          </option>
        ))}
      </select>
      {v.layoutPart && <DevPartTools host={host} v={v} withStyle={false} />}
      <button type="button" className="lst-btn" disabled={!v.canUndo} onClick={() => host.undo()} aria-label="Undo your last edit">
        <Icon d={ICONS.undo} />
      </button>
    </div>
  );
}

// ---------------------------------------------------------------- menu and shortcuts

/** The one reason several entries are off for (a slide built in code, the agent at
 *  work): said once over the menu instead of under each. */
function sharedReason(sections: MenuSection[]): string | null {
  const reasons = sections.flatMap((g) => g.items.map((i) => i.disabled).filter((d): d is string => d !== null));
  return reasons.length >= 2 && reasons.every((r) => r === reasons[0]) ? reasons[0]! : null;
}

/** The context menu of a right click on the slide in Edit mode: the commands for what
 *  the right click selected (or the slide's own when nothing is), from the registry, as
 *  the dashboard's menu has them. The page only said where the click was. */
export function DevContextMenu({ host }: { host: EditHost }) {
  const v = useEditView(host);
  const ref = useRef<HTMLDivElement | null>(null);
  const [asking, setAsking] = useState<{ id: CommandId; value: string } | null>(null);
  const [open, setOpen] = useState<CommandId | null>(null);
  const [at, setAt] = useState<{ left: number; top: number } | null>(null);
  const menu = v?.menu ?? null;
  useLayoutEffect(() => {
    const el = ref.current;
    const stage = el?.offsetParent;
    if (!el || !menu || !(stage instanceof HTMLElement)) return;
    // At the pointer, kept inside the frame area.
    const left = Math.max(4, Math.min(menu.x * stage.clientWidth, stage.clientWidth - el.offsetWidth - 4));
    const top = Math.max(4, Math.min(menu.y * stage.clientHeight, stage.clientHeight - el.offsetHeight - 4));
    setAt((p) => (p && p.left === left && p.top === top ? p : { left, top }));
  });
  useEffect(() => {
    if (!menu) {
      setAsking(null);
      setOpen(null);
      setAt(null);
      return;
    }
    ref.current?.querySelector<HTMLElement>("button:not(:disabled)")?.focus();
    const away = (e: PointerEvent) => !ref.current?.contains(e.target as Node) && host.closeMenu();
    window.addEventListener("pointerdown", away, true);
    return () => window.removeEventListener("pointerdown", away, true);
  }, [menu, host]);
  if (!v?.on || !menu) return null;
  const sections = slideMenu(host.state());
  const shared = sharedReason(sections);
  const mac = isMac();
  const run = (id: CommandId, value?: string | null) => {
    void host.run(id, value === undefined ? undefined : { value }).then((r) => {
      // A field to fill first (a link's address, a figure): asked in the bar's words.
      if (r && "input" in r) host.actions.tell?.(r.input === "link" ? "Select the words, then add the link from the bar over the text." : "Use the bar over the slide for this.");
    });
  };
  const onKey = (e: ReactKeyboardEvent) => {
    // The menu's keys are its own, never the editor's or the deck's.
    e.stopPropagation();
    if (e.key === "Escape") {
      e.preventDefault();
      return host.closeMenu();
    }
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault();
    const items = [...(ref.current?.querySelectorAll<HTMLElement>("button:not(:disabled)") ?? [])];
    const i = items.indexOf(document.activeElement as HTMLElement);
    items[(i + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length]?.focus();
  };
  return (
    <div ref={ref} className="lst-menu" role="menu" aria-label="Edit" data-testid="dev-context-menu" style={at ?? { left: 0, top: 0, visibility: "hidden" }} onKeyDown={onKey} onContextMenu={(e) => e.preventDefault()}>
      {shared && <p className="lst-menu-note">{shared}</p>}
      {sections.map((g, n) => (
        <div key={g.id} role="group" className="lst-menu-group" data-first={n === 0 || undefined}>
          {g.items.map((item) => {
            const key = item.keys[0];
            if (asking?.id === item.id)
              return (
                <form key={item.id} className="lst-menu-field" onSubmit={(e) => (e.preventDefault(), run(item.id, asking.value))}>
                  <input className="lst-input" autoFocus aria-label={item.title} value={asking.value} onChange={(e) => setAsking({ id: item.id, value: e.target.value })} />
                </form>
              );
            return (
              <div key={item.id}>
                <button
                  type="button"
                  role="menuitem"
                  className="lst-menu-item"
                  data-command={item.id}
                  data-pressed={item.pressed || undefined}
                  disabled={!!item.disabled}
                  title={item.disabled ?? item.hint ?? item.title}
                  aria-haspopup={item.options ? "menu" : undefined}
                  aria-expanded={item.options ? open === item.id : undefined}
                  onClick={() => (item.options ? setOpen(open === item.id ? null : item.id) : run(item.id))}
                >
                  <span className="lst-menu-title">
                    {item.title}
                    {item.value && <span className="lst-menu-value"> {item.options?.find((o) => o.value === item.value)?.label ?? item.value}</span>}
                    {item.disabled && !shared && <span className="lst-menu-why">{item.disabled}</span>}
                  </span>
                  {key && !item.disabled && <kbd className="lst-menu-key">{keyLabel(key, mac)}</kbd>}
                </button>
                {item.options && open === item.id && (
                  <div role="menu" className="lst-menu-sub" aria-label={item.title}>
                    {item.options.map((o) => (
                      <button key={o.value ?? "none"} type="button" role="menuitemradio" aria-checked={o.value === item.value} className="lst-menu-item" onClick={() => run(item.id, o.value)}>
                        <span className="lst-menu-title">{o.label}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      ))}
    </div>
  );
}

/** The keys of Edit mode, from the registry: `?` opens it (when nothing is being
 *  typed), Esc closes it. The slide rail's keys are the dashboard's only. */
export function DevShortcutSheet({ host }: { host: EditHost }) {
  const v = useEditView(host);
  const ref = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (v?.sheet) ref.current?.focus();
  }, [v?.sheet]);
  if (!v?.on || !v.sheet) return null;
  const mac = isMac();
  const groups = shortcutSheet()
    .map((g) => ({ ...g, entries: g.entries.filter((e) => !e.id.startsWith("typing.") ? !command(e.id as CommandId).rail && !command(e.id as CommandId).editorOnly : true) }))
    .filter((g) => g.entries.length > 0);
  return (
    <div
      ref={ref}
      className="lst-sheet"
      role="dialog"
      aria-label="Keyboard shortcuts"
      tabIndex={-1}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Escape" || e.key === "?") {
          e.preventDefault();
          host.closeSheet();
        }
      }}
    >
      <header className="lst-sheet-hdr">
        <h2>Keyboard shortcuts</h2>
        <button type="button" className="lst-btn" onClick={() => host.closeSheet()} aria-label="Close the shortcuts">
          Close
        </button>
      </header>
      <div className="lst-sheet-body">
        {groups.map((g) => (
          <section key={g.group}>
            <h3>{g.group}</h3>
            <dl>
              {g.entries.map((e) => (
                <div key={e.id} className="lst-sheet-row">
                  <dt>
                    {e.title}
                    {e.when && <span className="lst-sheet-when"> ({e.when})</span>}
                  </dt>
                  <dd>
                    {e.keys.map((k) => (
                      <kbd key={k}>{keyLabel(k, mac)}</kbd>
                    ))}
                  </dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
      </div>
    </div>
  );
}
