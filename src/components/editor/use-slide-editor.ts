"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useT } from "@/components/locale-provider";
import { stripInspectorAttrs } from "@/lib/inspector-utils";
import { updateSlideFonts } from "@/lib/slide-html";
import {
  canRedo, canUndo, createHistory, pushHistory, redo, undo, type History,
} from "@/lib/slide-history";
import type { Slide } from "@/types/carousel";

const SAVE_DELAY = 450;

interface Options {
  carouselId: string;
  slides: Slide[];
  activeSlide: number;
  iframeRef: React.RefObject<HTMLIFrameElement | null>;
  onRestore: () => void;
  onSaved: (slide: Slide) => void;
}

interface EditingSession {
  doc: Document;
  // The server compares exact strings. The browser may have normalized the
  // markup on load, so use a different baseline to detect actual edits.
  server: Slide;
  baseline: string;
  latest: string;
  pending?: Promise<void>;
}

function snapshot(doc: Document) {
  return stripInspectorAttrs(doc.body.innerHTML);
}

function isDirty(session: EditingSession) {
  return session.latest !== session.baseline;
}

export function useSlideEditor({
  carouselId, slides, activeSlide, iframeRef, onRestore, onSaved,
}: Options) {
  const t = useT();
  const slide = slides[activeSlide];
  const activeId = slide?.id;
  const [histories, setHistories] = useState<Record<string, History>>({});
  // Only the interactive iframe needs a stable srcDoc. Read-only views always
  // render the last gesture, even while the save is in flight.
  const [canvasRevision, setCanvasRevision] = useState(0);
  const [view, setView] = useState<{ id: string; source: string; live: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [mutationTick, setMutationTick] = useState(0);
  const session = useRef<EditingSession | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const save = useCallback((s: EditingSession): Promise<void> => {
    if (s.pending) return s.pending;
    if (!isDirty(s)) {
      setSaving(false);
      setSaveError(null);
      return Promise.resolve();
    }
    setSaving(true);
    const drain = async () => {
      // A newer edit can arrive during the await. Serializing the requests
      // means a slow response can never overwrite a later gesture.
      while (isDirty(s)) {
        const html = s.latest;
        const body = JSON.stringify({ html, expectedHtml: s.server.html });
        const res = await fetch(`/api/carousels/${carouselId}/slides/${s.server.id}`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body,
          keepalive: new Blob([body]).size < 64000,
        });
        if (res.status === 409) throw new Error("conflict");
        if (!res.ok) throw new Error("save");
        s.server = await res.json();
        s.baseline = html;
        onSaved(s.server);
      }
    };
    s.pending = drain().then(() => {
      if (session.current === s) setSaveError(null);
    }).catch((err) => {
      const message = err instanceof Error && err.message === "conflict"
        ? t("Another edit was saved elsewhere. Copy your changes before reloading.")
        : t("Couldn't save this slide. Your changes are still here. Try again.");
      if (session.current === s) setSaveError(message);
      throw new Error(message);
    }).finally(() => {
      s.pending = undefined;
      if (session.current === s) setSaving(false);
    });
    return s.pending;
  }, [carouselId, onSaved, t]);

  const flush = useCallback(async () => {
    clearTimeout(timer.current);
    const s = session.current;
    if (!s) return;
    // Also catch text still being composed when leaving the editor.
    if (s.doc.body && s.doc === iframeRef.current?.contentDocument) {
      s.latest = snapshot(s.doc);
    }
    await save(s);
  }, [iframeRef, save]);

  const schedule = useCallback((s: EditingSession, html: string) => {
    s.latest = html;
    updateSlideFonts(s.doc, html);
    setView(prev => prev?.id === s.server.id ? { ...prev, live: html } : prev);
    setMutationTick(n => n + 1);
    setSaving(true);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      void save(s).catch(() => { /* the error and retry stay in the editor */ });
    }, SAVE_DELAY);
  }, [save]);

  const commit = useCallback(() => {
    const s = session.current;
    if (!s || s.server.id !== activeId || s.doc !== iframeRef.current?.contentDocument) return;
    const html = snapshot(s.doc);
    setHistories(prev => ({
      ...prev,
      [activeId]: pushHistory(prev[activeId] ?? createHistory(s.baseline), html),
    }));
    schedule(s, html);
  }, [activeId, iframeRef, schedule]);

  const history = activeId ? histories[activeId] : undefined;
  const step = (direction: "undo" | "redo") => {
    const s = session.current;
    if (!s || !history || s.server.id !== activeId) return;
    const result = direction === "undo" ? undo(history) : redo(history);
    if (!result) return;
    setHistories(prev => ({ ...prev, [activeId]: result.history }));
    s.doc.body.innerHTML = result.snapshot;
    onRestore();
    schedule(s, result.snapshot);
  };

  const registerIframe = () => {
    const doc = iframeRef.current?.contentDocument;
    if (!slide || !doc?.body) return;
    const html = snapshot(doc);
    session.current = { doc, server: slide, baseline: html, latest: html };
    setView({ id: slide.id, source: slide.html, live: slide.html });
    setHistories(prev => prev[slide.id] ? prev : { ...prev, [slide.id]: createHistory(html) });
    setSaveError(null);
    setSaving(false);
  };

  const dropLocal = useCallback((ids: string[]) => {
    if (!ids.length) return;
    const s = session.current;
    if (s && ids.includes(s.server.id)) {
      clearTimeout(timer.current);
      session.current = null;
      // Reverting the first edit can restore the *same* srcDoc that was
      // pinned at mount. Force a fresh document even in that case.
      setCanvasRevision(n => n + 1);
      setSaving(false);
      setSaveError(null);
    }
    setView(prev => prev && ids.includes(prev.id) ? null : prev);
    setHistories(prev => {
      if (!ids.some(id => id in prev)) return prev;
      const next = { ...prev };
      for (const id of ids) delete next[id];
      return next;
    });
  }, []);

  useEffect(() => {
    const leave = () => {
      const s = session.current;
      if (!s) return;
      clearTimeout(timer.current);
      if (s.doc.body && s.doc === iframeRef.current?.contentDocument) {
        s.latest = snapshot(s.doc);
      }
      if (isDirty(s)) void save(s).catch(() => {});
    };
    const onHide = () => { if (document.visibilityState === "hidden") leave(); };
    window.addEventListener("beforeunload", leave);
    document.addEventListener("visibilitychange", onHide);
    return () => {
      window.removeEventListener("beforeunload", leave);
      document.removeEventListener("visibilitychange", onHide);
      leave();
    };
  }, [save, iframeRef]);

  // A caller that just awaited flush still holds its pre-await React state.
  const savedSlides = useCallback(() => {
    const saved = session.current?.server;
    return slides.map(s => saved?.id === s.id ? saved : s);
  }, [slides]);
  const hasPending = useCallback(() => {
    const s = session.current;
    return !!s && (!!s.pending || isDirty(s) || !!s.doc.querySelector('[contenteditable]:not([contenteditable="false"])'));
  }, []);

  return {
    canvasRevision,
    canvasHtml: view?.id === activeId ? view?.source : slide?.html,
    previewHtml: view?.id === activeId ? view?.live : slide?.html,
    saving, saveError, commit, flush, savedSlides, hasPending, registerIframe, dropLocal,
    undo: () => step("undo"),
    redo: () => step("redo"),
    canUndo: !!history && canUndo(history),
    canRedo: !!history && canRedo(history),
    mutationTick,
  };
}
