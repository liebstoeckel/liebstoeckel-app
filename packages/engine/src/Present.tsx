import { useEffect, useMemo, useState } from "react";
import * as Y from "yjs";
import { useTheme } from "@liebstoeckel/plugin-ui";
import { themeToCss, type Theme } from "@liebstoeckel/theme";
import { registerPluginInstance, type Delivery, type PluginDef, type Refusal } from "@liebstoeckel/plugin-sdk";
import { Deck, type DeckProps } from "./Deck";
import { BackdropProvider } from "./backdrop";
import { PresenterView } from "./PresenterView";
import { CaptureView } from "./CaptureView";
import { RailView } from "./RailView";
import { PrintView } from "./PrintView";
import { LiveProvider, type AudienceSource, type LiveContextValue } from "./live/Plugin";
import { detectLive } from "./live/detect";
import { connectLive } from "./live/connect";
import type { LiveState } from "./live/protocol";
import { getParticipantId } from "./live/participant";
import { captureRequest, printRequest, railRequest } from "./build/capture-protocol";

/** Concatenate deck-defined brand themes into one CSS string of `[data-brand]`
 *  blocks (empty when none). Pure, unit-testable without a DOM. */
export function brandThemesCss(themes?: Theme[]): string {
  return (themes ?? []).map(themeToCss).join("\n");
}

/** Whether to render the presenter confidence monitor: the `#presenter` hash asks
 *  for it, but a live **viewer** must never reach it (it exposes speaker notes and
 *  the plugin presenter consoles). Standalone (`role === undefined`) keeps the
 *  hash-gate as the presenter mechanism. Pure, DOM-free. */
export function presenterViewRequested(hash: string, role?: string): boolean {
  return hash.includes("presenter") && role !== "viewer";
}

// Single entry point for a presentation. Detects a live server (the bootstrap the
// server injects), connects the shared Yjs doc, and provides plugin context. Falls
// back to the standalone deck (BroadcastChannel presenter view via the P key).
export function Present(props: DeckProps) {
  // Build-time thumbnail capture short-circuits everything else: no live connect,
  // no nav, no presenter, just a motionless slide for the headless screenshotter.
  // Gate the live connection on it (hooks still run unconditionally).
  const [capture] = useState(() => captureRequest());
  const [print] = useState(() => printRequest());
  const [rail] = useState(() => railRequest());
  const info = useMemo(() => (capture || print || rail ? null : detectLive()), [capture, print, rail]);
  const participant = useMemo(() => getParticipantId(undefined, undefined, info?.participant), [info]);
  const theme = useTheme();
  const registry = useMemo(
    () =>
      Object.fromEntries((props.plugins ?? []).map((p) => [p.id, p])) as Record<
        string,
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        PluginDef<any>
      >,
    [props.plugins],
  );
  const conn = useMemo(() => (info ? connectLive(info, participant) : null), [info, participant]);
  const [doc, setDoc] = useState<Y.Doc>(() => conn?.doc ?? new Y.Doc());
  const [connection, setConnection] = useState<LiveState | undefined>(undefined);
  const [refusals, setRefusals] = useState<ReadonlyMap<string, Refusal> | undefined>(undefined);
  const [delivery, setDelivery] = useState<ReadonlyMap<string, Delivery> | undefined>(undefined);
  const [synced, setSynced] = useState(() => conn?.synced ?? true);
  // The device's own word on the network. It knows at once when a phone goes offline,
  // while the live connection only notices a dead socket at its next keepalive.
  const [online, setOnline] = useState(() => typeof navigator === "undefined" || navigator.onLine !== false);
  useEffect(() => {
    if (!info || typeof window === "undefined") return;
    const update = () => setOnline(navigator.onLine !== false);
    update();
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    return () => {
      window.removeEventListener("online", update);
      window.removeEventListener("offline", update);
    };
  }, [info]);
  // A stable source, so a new count re-renders only what shows it.
  const audience = useMemo<AudienceSource | undefined>(
    () => (conn ? { get: () => conn.audience, subscribe: (cb) => conn.onAudience(cb) } : undefined),
    [conn],
  );
  useEffect(() => {
    if (!conn) return;
    // A viewer's doc is replaced when the server refuses one of its writes.
    setDoc(conn.doc);
    conn.onDoc(setDoc);
    conn.onRefusals(setRefusals);
    conn.onDelivery(setDelivery);
    conn.onState(setConnection);
    // Plugins see the session state only once it has arrived; their writes wait for it.
    return conn.onSynced(() => setSynced(true));
  }, [conn]);

  // A plugin with global surfaces + a presenter console (e.g. Q&A) can be used without an
  // on-slide placement, so register its default instance in the doc index, otherwise the
  // presenter console, which discovers instances from placements, wouldn't find
  // it. Runs in both the Deck and the presenter window, so it doesn't depend on a viewer
  // being connected.
  useEffect(() => {
    if (!info) return;
    for (const [id, def] of Object.entries(registry)) {
      if (def.client.presenter && def.client.global) registerPluginInstance(doc, id, "");
    }
  }, [info, registry, doc]);

  const value: LiveContextValue = {
    live: !!info,
    role: info?.role ?? "presenter",
    participant,
    doc,
    theme,
    viewerUrl: info?.viewer,
    audienceInputKeptDays: info?.audienceInputKeptDays,
    connection: info ? connection : undefined,
    online: info ? online : undefined,
    audience,
    refusals: info ? refusals : undefined,
    delivery: info ? delivery : undefined,
    synced: conn ? synced : true,
    gate: conn ?? undefined,
    plugins: registry,
  };

  // The presenter confidence monitor is selected by the #presenter hash, but in a
  // live session a *viewer* must never reach it (it leaks speaker notes + presenter
  // consoles). Standalone (no live role) keeps the hash-gate. The hash is followed
  // while the page is open, so adding or removing it switches views without a reload.
  const [hash, setHash] = useState(() => (typeof location !== "undefined" ? location.hash : ""));
  useEffect(() => {
    if (typeof window === "undefined") return;
    const onHash = () => setHash(location.hash);
    onHash();
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);
  const isPresenterWindow = presenterViewRequested(hash, info?.role);

  // Deck-defined brands → an injected `[data-brand]` stylesheet (so a deck can ship
  // its own brand without editing the theme package). Rendered in every view.
  const css = brandThemesCss(props.brandThemes);
  const brandStyle = css ? <style data-brand-themes>{css}</style> : null;

  if (capture)
    return (
      <BackdropProvider backdrop={props.backdrop} slides={props.slides}>
        {brandStyle}
        <CaptureView {...props} />
      </BackdropProvider>
    );

  if (rail)
    return (
      <BackdropProvider backdrop={props.backdrop} slides={props.slides}>
        {brandStyle}
        <RailView {...props} />
      </BackdropProvider>
    );

  if (print)
    return (
      <BackdropProvider backdrop={props.backdrop} slides={props.slides}>
        {brandStyle}
        <PrintView {...props} />
      </BackdropProvider>
    );

  // The confidence monitor (#presenter) works standalone (BroadcastChannel) and
  // live (shared Yjs doc), it reads the same controller as the audience Deck.
  const view = isPresenterWindow ? <PresenterView {...props} /> : <Deck {...props} />;
  return (
    <LiveProvider value={value}>
      <BackdropProvider backdrop={props.backdrop} slides={props.slides}>
        {brandStyle}
        {view}
      </BackdropProvider>
    </LiveProvider>
  );
}
