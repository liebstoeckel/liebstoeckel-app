import { type KeyboardEvent as ReactKeyboardEvent, type ReactNode, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import "@fontsource-variable/schibsted-grotesk";
import "@fontsource-variable/jetbrains-mono";
import type { AnnotationEntry, DevTransport } from "../drawer/bridge";
import { MAX_FIGURE, figureHint } from "../src/edit/figure";
import { command, commandView, shortcutSheet, type CommandId } from "../src/edit/commands";
import { barMenu, menuHeading, slideMenu, type MenuItem, type MenuSection } from "../src/edit/menu";
import { isMac, keyLabel } from "../src/edit/keys";
import { lockReason } from "../src/edit/locked";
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

/** The note just pinned to a locked part, open for the author: the reason is its first
 *  line already; what they add goes under it, in the same annotation. */
function NoteForm({ host, noted }: { host: EditHost; noted: NonNullable<EditView["noted"]> }) {
  const [text, setText] = useState(noted.text);
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => ref.current?.focus(), []);
  return (
    <form
      className="lst-insert-form"
      data-testid="lock-note"
      onSubmit={(e) => {
        e.preventDefault();
        void host.noteMore(text, true);
      }}
    >
      <span className="lst-hint">Noted for your agent on slide {noted.slide + 1}, with the reason. Add what you want it to do:</span>
      <textarea
        ref={ref}
        className="lst-input"
        rows={3}
        value={text}
        placeholder="Make the heading shorter, or move this part to the left"
        aria-label="What your agent should do with this part"
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") host.closeNote();
          if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
            e.preventDefault();
            void host.noteMore(text, true);
          }
        }}
      />
      <span className="lst-row">
        <button type="button" className="lst-btn" onClick={() => host.closeNote()}>
          Close
        </button>
        <button type="submit" className="lst-btn" data-primary="true" disabled={!text.trim() || noted.saving}>
          Save
        </button>
      </span>
    </form>
  );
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
    // Beside Note it for your agent, the reason alone (its advice is for the dashboard's assistant).
    (v.notice?.note ? lockReason(v.notice.note.why) : v.notice?.text) ??
    (v.saving === "saving"
      ? "Saving..."
      : v.saving === "saved"
        ? "Saved to the slide's file"
        : v.on
          ? v.session
            ? v.layoutPart
              ? `Enter to finish. Select words for bold, underline, a link, a colour, a highlight or a size. Drag the handle under the frame to move ${v.layoutPart.noun}; Esc to style all of it.`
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
          {v.notice?.conflict && (
            <>
              {" "}
              On disk: <q>{v.notice.conflict.theirs}</q>{" "}
              <button type="button" className="lst-btn" onClick={() => host.conflict("mine")}>
                Use my text
              </button>{" "}
              <button type="button" className="lst-btn" onClick={() => host.conflict("theirs")}>
                Undo my typing
              </button>
            </>
          )}
        </p>
        {v.notice?.note && (
          <div className="lst-row">
            <button type="button" className="lst-btn" title="Pin a note to this part, with the reason, for your agent to pick up on Send" onClick={() => void host.noteIt()}>
              <Icon d={ICONS.comment} /> Note it for your agent
            </button>
          </div>
        )}
        {v.noted && <NoteForm key={v.noted.id} host={host} noted={v.noted} />}
      </div>
    </section>
  );
}

/** The docked bar's short words for a command (its whole title is the tooltip). */
const BAR_LABELS: Partial<Record<CommandId, string>> = {
  bold: "B",
  italic: "I",
  strike: "S",
  link: "Link",
  "item.add": "+ Add",
  "item.up": "Up",
  "item.down": "Down",
  "item.otherColumn": "Other column",
  "item.delete": "Delete",
  reset: "Reset",
  "part.free": "Place freely",
  "layer.putBack": "Back into the layout",
  "block.up": "Up",
  "block.down": "Down",
  "block.delete": "Delete",
  "size.down": "A\u2212",
  "size.up": "A+",
};

/** What is selected, in the bar's words. */
function selectedWords(v: EditView, host: EditHost): string {
  const s = host.state();
  const noun = s.part?.noun ?? s.block?.noun ?? (s.sized ? "the chart" : null);
  const cap = (t: string) => `${t.charAt(0).toUpperCase()}${t.slice(1)}`;
  if (s.many) return `${s.many.items.length} parts selected`;
  if (v.session) return noun ? `Typing in ${noun}` : "Typing";
  return noun ? cap(noun) : "Click a part of the slide";
}

/** The bar above the slide in Edit mode: Undo, Redo, what is selected, and the
 *  commands for it from the registry, as the context menu has them. It keeps its
 *  height whatever is selected, so the slide never moves under it. */
export function DevEditBar({ host }: { host: EditHost }) {
  const v = useEditView(host);
  const [link, setLink] = useState<string | null>(null);
  const selectedKey = `${v?.session?.id ?? ""}:${v?.layoutPart?.name ?? ""}:${v?.part ?? ""}`;
  useEffect(() => setLink(null), [selectedKey]);
  if (!v?.on) return null;
  const s = host.state();
  const sections = barMenu(s);
  const mac = isMac();
  const run = (id: CommandId, value?: string | null) =>
    void host.run(id, value === undefined ? undefined : { value }).then((r) => {
      if (r && "input" in r && r.input === "link") setLink("");
    });
  const label = (id: CommandId, title: string) => (id === "hide" ? ((s.many ? s.many.items.every((i) => i.current.hidden) : s.part?.current.hidden) ? "Show" : "Hide") : (BAR_LABELS[id] ?? title));
  return (
    <div
      className="lst-dockbar"
      role="toolbar"
      aria-label="Edit the slide"
      data-testid="dev-edit-bar"
      onMouseDown={(e) => !(e.target instanceof HTMLSelectElement) && !(e.target instanceof HTMLInputElement) && e.preventDefault()}
    >
      <button type="button" className="lst-btn" disabled={!v.canUndo} onClick={() => host.undo()} title={`Undo your last edit (${keyLabel("Mod+Z", mac)})`} aria-label="Undo your last edit">
        <Icon d={ICONS.undo} />
      </button>
      <span className="lst-dockbar-what" aria-live="polite">
        {selectedWords(v, host)}
      </span>
      {/* Insert a text box or a shape: a placing cursor on the slide, a click puts it there. */}
      {INSERTS.some((i) => commandView(i.id, s).shown) && (
        <div role="group" className="lst-dockbar-group">
          <select
            className="lst-btn"
            aria-label="Insert"
            title={commandView("insert.text", s).disabled ?? "Insert on this slide: then click where it goes"}
            data-command="insert"
            disabled={!!commandView("insert.text", s).disabled}
            value=""
            onChange={(e) => e.target.value && run(e.target.value as CommandId)}
          >
            <option value="">Insert</option>
            {INSERTS.filter((i) => commandView(i.id, s).shown).map((i) => (
              <option key={i.id} value={i.id}>
                {i.label}
              </option>
            ))}
          </select>
        </div>
      )}
      {sections.map((g) => (
        <div key={g.id} role="group" className="lst-dockbar-group">
          {g.items.map((it) => {
            // The bar's entries are commands, never submenus.
            const item = it as MenuItem & { id: CommandId };
            const key = item.keys[0];
            const title = item.disabled ?? (key ? `${item.hint ?? item.title} (${keyLabel(key, mac)})` : (item.hint ?? item.title));
            if (item.id === "ask") return null;
            if (item.id === "figure" && v.layoutPart?.figure) return <DevFigureTool key={`figure:${v.layoutPart.name}`} host={host} v={v} />;
            if (item.id === "link" && link !== null)
              return (
                <form
                  key={item.id}
                  className="lst-row"
                  onSubmit={(e) => {
                    e.preventDefault();
                    // The link command checks the address (and says why not).
                    const t = link.trim();
                    if (t) run("link", t);
                    setLink(null);
                  }}
                >
                  <input className="lst-input" autoFocus aria-label="Link address" placeholder="liebstoeckel.app" value={link} onChange={(e) => setLink(e.target.value)} onKeyDown={(e) => e.key === "Escape" && (e.stopPropagation(), setLink(null))} />
                </form>
              );
            if (item.options)
              return (
                <select
                  key={item.id}
                  className="lst-btn"
                  aria-label={item.title}
                  title={title}
                  data-command={item.id}
                  disabled={!!item.disabled}
                  value={item.value ?? ""}
                  onChange={(e) => e.target.value && run(item.id, e.target.value === "-" ? null : e.target.value)}
                >
                  <option value="">{item.title}</option>
                  {item.options.map((o) => (
                    <option key={o.value ?? "-"} value={o.value ?? "-"}>
                      {o.label}
                    </option>
                  ))}
                </select>
              );
            const text = label(item.id, item.title);
            // Smaller, the size the words show now (a dash when they differ), Larger.
            const size = item.id === "size.up" ? commandView("size", s) : null;
            const shown = size?.shown ? <span key="size" className="lst-dockbar-size" title={size.title} data-command="size">{size.value ?? "\u2013"}</span> : null;
            const button = (
              <button
                key={item.id}
                type="button"
                className="lst-btn"
                data-command={item.id}
                aria-pressed={item.mixed ? "mixed" : item.pressed}
                data-active={String(item.pressed)}
                data-mixed={item.mixed ? "" : undefined}
                disabled={!!item.disabled}
                title={item.mixed ? `${title}. Mixed: some of the selected parts have it, some do not.` : title}
                aria-label={text === item.title ? undefined : (item.hint ?? item.title)}
                onClick={() => run(item.id)}
              >
                {item.id === "bold" ? <b>B</b> : item.id === "italic" ? <i>I</i> : item.id === "strike" ? <s>S</s> : item.id === "underline" ? <u>U</u> : text}
              </button>
            );
            return shown ? [shown, button] : button;
          })}
        </div>
      ))}
    </div>
  );
}

/** What the bar's Insert puts on the slide (pictures are the agent's in the dev shell). */
const INSERTS: ReadonlyArray<{ id: CommandId; label: string }> = [
  { id: "insert.text", label: "Text box" },
  { id: "insert.rect", label: "Rectangle" },
  { id: "insert.ellipse", label: "Ellipse" },
  { id: "insert.line", label: "Line" },
  { id: "insert.arrow", label: "Arrow" },
];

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
        const r = await host.run("figure", { value });
        if (r && "refused" in r) setError(r.refused);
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
  /** The submenus and choices opened, outermost first. */
  const [open, setOpen] = useState<string[]>([]);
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
      setOpen([]);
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
      if (r && "input" in r) host.actions.tell?.(r.input === "link" ? "Select the words, then add the link from the bar above the slide." : "Use the bar above the slide for this.");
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
      <p className="lst-menu-heading">{menuHeading(host.state())}</p>
      {shared && <p className="lst-menu-note">{shared}</p>}
      {sections.map((g, n) => (
        <div key={g.id} role="group" className="lst-menu-group" data-first={n === 0 || undefined} data-row={g.row || undefined}>
          {g.items.map((item) => (
            <DevMenuEntry key={item.id} item={item} row={!!g.row} quiet={!!shared} mac={mac} open={open} setOpen={setOpen} asking={asking} setAsking={setAsking} run={run} />
          ))}
        </div>
      ))}
    </div>
  );
}

/** One entry of the dev menu: a command, a choice of values, or a submenu of commands
 *  (Order, Move, Insert), opened in place. */
function DevMenuEntry({ item, row, quiet, mac, open, setOpen, asking, setAsking, run }: { item: MenuItem; row: boolean; quiet: boolean; mac: boolean; open: string[]; setOpen: (o: string[]) => void; asking: { id: CommandId; value: string } | null; setAsking: (a: { id: CommandId; value: string } | null) => void; run: (id: CommandId, value?: string | null) => void }) {
  const key = item.keys[0];
  const isOpen = open.includes(item.id);
  const toggle = () => setOpen(isOpen ? open.filter((o) => o !== item.id) : [...open, item.id]);
  if (asking?.id === item.id)
    return (
      <form className="lst-menu-field" onSubmit={(e) => (e.preventDefault(), run(asking.id, asking.value))}>
        <input className="lst-input" autoFocus aria-label={item.title} value={asking.value} onChange={(e) => setAsking({ id: asking.id, value: e.target.value })} />
      </form>
    );
  const pick = () => (item.items || item.options ? toggle() : run(item.id as CommandId, item.arg ? item.arg.value : undefined));
  return (
    <div className={row ? "lst-menu-cell" : undefined}>
      <button
        type="button"
        role="menuitem"
        className="lst-menu-item"
        data-command={item.items ? undefined : item.id}
        data-sub={item.items ? item.id : undefined}
        data-pressed={item.pressed || undefined}
        disabled={!!item.disabled}
        title={item.disabled ?? (key ? `${item.hint ?? item.title} (${keyLabel(key, mac)})` : (item.hint ?? item.title))}
        aria-haspopup={item.options || item.items ? "menu" : undefined}
        aria-expanded={item.options || item.items ? isOpen : undefined}
        onClick={pick}
      >
        <span className="lst-menu-title">
          {item.title}
          {item.value && <span className="lst-menu-value"> {item.options?.find((o) => o.value === item.value)?.label ?? item.value}</span>}
        </span>
        {key && !item.disabled && !row && <kbd className="lst-menu-key">{keyLabel(key, mac)}</kbd>}
      </button>
      {item.options && isOpen && (
        <div role="menu" className="lst-menu-sub" aria-label={item.title}>
          {item.options.map((o) => (
            <button key={o.value ?? "none"} type="button" role="menuitemradio" aria-checked={o.value === item.value} className="lst-menu-item" onClick={() => run(item.id as CommandId, o.value)}>
              <span className="lst-menu-title">{o.label}</span>
            </button>
          ))}
        </div>
      )}
      {item.items && isOpen && (
        <div role="menu" className="lst-menu-sub" aria-label={item.title}>
          {item.items.map((i) => (
            <DevMenuEntry key={i.id} item={i} row={false} quiet={quiet} mac={mac} open={open} setOpen={setOpen} asking={asking} setAsking={setAsking} run={run} />
          ))}
        </div>
      )}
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
