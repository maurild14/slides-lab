"use client";

import { useEffect, useState, useCallback, useRef, useMemo, use } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Trash2, Grid3X3, Bookmark, Maximize2, Layers, X } from "lucide-react";
import { TopBar } from "@/components/layout/TopBar";
import { Button, IconButton } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { BrandSetup } from "@/components/brand/BrandSetup";
import { ToolRail, type RailTab } from "@/components/editor/rail/ToolRail";
import { LayersPanel } from "@/components/editor/LayersPanel";
import { CarouselPreview } from "@/components/editor/CarouselPreview";
import { SlideFilmstrip } from "@/components/editor/SlideFilmstrip";
import { AspectRatioSelector } from "@/components/editor/AspectRatioSelector";
import { ExportButton } from "@/components/editor/ExportButton";
import { CaptionPanel } from "@/components/editor/CaptionPanel";
import { FullscreenPreview } from "@/components/editor/FullscreenPreview";
import { InspectorPanel } from "@/components/editor/inspector/InspectorPanel";
import type { SectionFocus } from "@/components/editor/inspector/InspectorFields";
import { SlideCanvas } from "@/components/editor/SlideCanvas";
import { CanvasToolbar } from "@/components/editor/CanvasToolbar";
import { ContextToolbar } from "@/components/editor/ContextToolbar";
import { useCanvasCommands } from "@/components/editor/canvas-commands";
import { useSlideEditor } from "@/components/editor/use-slide-editor";
import { clampZoom, getSlideRoot, zoomPanAt, isEditableLayer, insertSnippet, measureImage } from "@/lib/canvas-utils";
import {
  appendElementToHtml,
  applyBackgroundToHtml,
  reflowSlideHtml,
} from "@/lib/slide-batch";
import { rgbToHex, stripInspectorAttrs } from "@/lib/inspector-utils";
import { cn } from "@/lib/utils";
import { useT } from "@/components/locale-provider";
import type { DragPayload } from "@/lib/slide-elements";
import type { BrandConfig } from "@/types/brand";
import { DEFAULT_BRAND, withBrandDefaults } from "@/types/brand";
import type { Carousel, AspectRatio, Slide } from "@/types/carousel";
import { DIMENSIONS } from "@/types/carousel";
import type { EngineStatus } from "@/lib/agents";

// Assume both engines work until /api/chat/check answers, so the panel doesn't
// flash an "install a CLI" empty state on every page load.
// Empty model/effort lists on purpose: this is what the panel shows for the
// moment before /api/chat/check answers, and the real lists live server-side
// next to the validation. Both dropdowns still have their "the CLI decides"
// option, which is the default anyway.
const OPTIMISTIC_ENGINES: EngineStatus[] = [
  {
    id: "claude",
    label: "Claude",
    available: true,
    supportsImagegen: false,
    models: [],
    efforts: [],
  },
  {
    id: "codex",
    label: "Codex",
    available: true,
    supportsImagegen: true,
    models: [],
    efforts: [],
  },
];

interface PageProps {
  params: Promise<{ id: string }>;
}

export default function CarouselEditorPage({ params }: PageProps) {
  const { id } = use(params);
  const router = useRouter();
  const t = useT();
  const [carousel, setCarouselState] = useState<Carousel | null>(null);
  const carouselRef = useRef<Carousel | null>(null);
  const readSeq = useRef(0);
  const setCarousel = useCallback((data: Carousel) => {
    carouselRef.current = data;
    setCarouselState(data);
  }, []);
  const [loadError, setLoadError] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [templateRevision, setTemplateRevision] = useState(0);
  const [enginesReady, setEnginesReady] = useState(false);
  const [showProperties, setShowProperties] = useState(false);
  const [notFound, setNotFound] = useState(false);
  const [activeSlide, setActiveSlide] = useState(0);
  const [engines, setEngines] = useState<EngineStatus[]>(OPTIMISTIC_ENGINES);
  const [railTab, setRailTab] = useState<RailTab | null>("ai");
  const [brand, setBrand] = useState<BrandConfig>(DEFAULT_BRAND);
  const [showBrandSetup, setShowBrandSetup] = useState(false);
  const [isGenerating, setIsGenerating] = useState(false);
  const [generatingIds, setGeneratingIds] = useState<string[]>([]);
  const [showSafeZones, setShowSafeZones] = useState(false);
  const [templateStatus, setTemplateStatus] = useState<"ok" | "error" | null>(null);
  const [showFullscreen, setShowFullscreen] = useState(false);
  const [selection, setSelection] = useState<HTMLElement[]>([]);
  const [iframeReadyTick, setIframeReadyTick] = useState(0);
  const [dragItem, setDragItem] = useState<DragPayload | null>(null);
  const [slideDocument, setSlideDocument] = useState<Document | null>(null);
  /**
   * Which advanced section the floating toolbar asked for. The counter is what
   * makes asking twice in a row re-open a section the user just collapsed.
   */
  const [advanced, setAdvanced] = useState<SectionFocus>(null);

  // Zoom and pan live in one object so a single functional update can move
  // both together: zooming about the cursor changes the pan, and computing it
  // from separately-rendered values drops deltas during a fast wheel burst.
  const [view, setView] = useState<{
    zoom: number | null; // null means "whatever fits the viewport"
    pan: { x: number; y: number };
  }>({ zoom: null, pan: { x: 0, y: 0 } });
  const [fitScale, setFitScale] = useState(0);
  const fitRef = useRef(0);

  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const chatInputRef = useRef<HTMLTextAreaElement | null>(null);
  /** Slide HTML as it stood when the current generation run started. */
  const genBaseRef = useRef<Record<string, string> | null>(null);

  const [confirmState, setConfirmState] = useState<{
    open: boolean;
    title: string;
    description: string;
    confirmLabel?: string;
    variant?: "destructive" | "default";
    secondaryLabel?: string;
    onSecondary?: () => void;
    onConfirm: () => void;
  }>({ open: false, title: "", description: "", onConfirm: () => {} });

  const canGenerateImages = engines.some((e) => e.available && e.supportsImagegen);
  const dimensions = DIMENSIONS[carousel?.aspectRatio ?? "4:5"];
  const activeSlideId = carousel?.slides[activeSlide]?.id ?? null;
  const slideLocked = activeSlideId !== null && generatingIds.includes(activeSlideId);

  const clearSelection = useCallback(() => setSelection([]), []);

  const openAdvanced = useCallback(
    (section: string) => {
      setShowProperties(true);
      setAdvanced((prev) => ({ section, n: (prev?.n ?? 0) + 1 }));
    },
    []
  );

  const onSaved = useCallback((saved: Slide) => {
    const current = carouselRef.current;
    if (!current) return;
    readSeq.current++;
    setCarousel({ ...current, slides: current.slides.map(s => s.id === saved.id ? saved : s) });
    if (genBaseRef.current) genBaseRef.current[saved.id] = saved.html;
  }, [setCarousel]);

  const editor = useSlideEditor({
    onSaved,
    carouselId: id,
    slides: carousel?.slides ?? [],
    activeSlide,
    iframeRef,
    onRestore: clearSelection,
  });

  const { dropLocal, hasPending, flush, savedSlides } = editor;
  const slides = (carousel?.slides ?? []).map((slide, index) =>
    index === activeSlide && editor.previewHtml !== undefined
      ? { ...slide, html: editor.previewHtml }
      : slide
  );
  const editableSelection = slideLocked ? [] : selection.filter(isEditableLayer);

  const commands = useCanvasCommands({
    iframeRef,
    selection,
    onSelectionChange: setSelection,
    onCommit: editor.commit,
    dimensions,
    enabled: !slideLocked,
  });

  /* ------------------------------------------------------------- loading */

  const syncCarousel = useCallback((data: Carousel, focusSlideId?: string) => {
    const previous = carouselRef.current;
    const base = genBaseRef.current;
    if (base) {
      setGeneratingIds(data.slides.filter(s => base[s.id] !== s.html).map(s => s.id));
    }
    const changed = previous?.slides.filter(old =>
      previous.aspectRatio !== data.aspectRatio ||
      !data.slides.some(s => s.id === old.id && s.html === old.html)
    ) ?? [];
    dropLocal(changed.map(s => s.id));
    if (!data.slides.length) {
      iframeRef.current = null;
      setSlideDocument(null);
      setSelection([]);
      setShowFullscreen(false);
    }
    setActiveSlide(index => {
      const target = focusSlideId ?? previous?.slides[index]?.id;
      if (!focusSlideId && base && previous && data.slides.length > previous.slides.length) {
        return data.slides.length - 1;
      }
      const next = data.slides.findIndex(s => s.id === target);
      return next >= 0 ? next : Math.max(0, Math.min(index, data.slides.length - 1));
    });
    setCarousel(data);
    setLoadError(false);
  }, [dropLocal, setCarousel]);

  const fetchCarousel = useCallback(async function refresh(focusSlideId?: string): Promise<void> {
    const seq = ++readSeq.current;
    try {
      const res = await fetch(`/api/carousels/${id}`);
      if (seq !== readSeq.current) return;
      if (res.status === 404) {
        setNotFound(true);
        return;
      }
      if (!res.ok) throw new Error();
      const data: Carousel = await res.json();
      if (seq !== readSeq.current) return;
      // A poll must never replace a draft, including one still being typed.
      if (hasPending()) await flush();
      if (seq === readSeq.current) syncCarousel(data, focusSlideId);
      else if (focusSlideId) await refresh(focusSlideId);
    } catch {
      if (seq === readSeq.current) setLoadError(true);
    }
  }, [id, hasPending, flush, syncCarousel]);

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      // Strict Mode can replace this effect before its first request starts.
      await Promise.resolve();
      if (cancelled) return;
      await fetchCarousel();
      if (cancelled) return;
      try {
        const res = await fetch("/api/chat/check");
        if (!res.ok) throw new Error();
        const data: { engines?: EngineStatus[] } = await res.json();
        if (data.engines) setEngines(data.engines);
      } catch {
        // If the check is unavailable the request can still report a CLI error.
      } finally {
        setEnginesReady(true);
      }
      try {
        setBrand(withBrandDefaults(await (await fetch("/api/brand")).json()));
      } catch {
        // The defaults are a usable palette on their own.
      }
    };
    void load();
    return () => { cancelled = true; };
  }, [fetchCarousel]);

  useEffect(() => {
    if (!isGenerating) return;
    const interval = setInterval(() => {
      if (!hasPending()) void fetchCarousel();
    }, 500);
    return () => clearInterval(interval);
  }, [isGenerating, fetchCarousel, hasPending]);

  /* ---------------------------------------------------------- zoom & pan */

  useEffect(() => {
    const narrow = window.matchMedia("(max-width: 767px)");
    const collapse = () => {
      if (narrow.matches) {
        setRailTab(null);
        setShowProperties(false);
      }
    };
    collapse();
    narrow.addEventListener("change", collapse);
    return () => narrow.removeEventListener("change", collapse);
  }, []);

  const onFitScale = useCallback((value: number) => {
    fitRef.current = value;
    setFitScale(value);
  }, []);

  const applyZoom = useCallback(
    (resolve: (from: number) => number, focus?: { x: number; y: number }) => {
      setView((v) => {
        const from = v.zoom ?? fitRef.current;
        if (from <= 0) return v;
        const to = clampZoom(resolve(from), fitRef.current || from);
        return {
          zoom: to,
          pan: focus
            ? zoomPanAt(v.pan, focus, dimensions.width, dimensions.height, from, to)
            : v.pan,
        };
      });
    },
    [dimensions]
  );

  const zoomTo = useCallback(
    (next: number, focus?: { x: number; y: number }) => applyZoom(() => next, focus),
    [applyZoom]
  );
  const zoomBy = useCallback(
    (factor: number, focus?: { x: number; y: number }) =>
      applyZoom((from) => from * factor, focus),
    [applyZoom]
  );
  const panBy = useCallback(
    (dx: number, dy: number) =>
      setView((v) => ({ ...v, pan: { x: v.pan.x + dx, y: v.pan.y + dy } })),
    []
  );
  const panTo = useCallback(
    (pan: { x: number; y: number }) => setView((v) => ({ ...v, pan })),
    []
  );
  const fitToScreen = useCallback(
    () => setView({ zoom: null, pan: { x: 0, y: 0 } }),
    []
  );

  // A new slide, or a new shape of slide, starts from a clean view.
  const [viewContext, setViewContext] = useState({
    slide: activeSlideId,
    ratio: carousel?.aspectRatio,
  });
  if (
    viewContext.slide !== activeSlideId ||
    viewContext.ratio !== carousel?.aspectRatio
  ) {
    setViewContext({ slide: activeSlideId, ratio: carousel?.aspectRatio });
    setSelection([]);
    setView({ zoom: null, pan: { x: 0, y: 0 } });
  }

  /* ----------------------------------------------------------- mutations */

  const ready = useCallback(async () => {
    try {
      await flush();
      return true;
    } catch {
      setShowFullscreen(false);
      return false;
    }
  }, [flush]);

  const mutate = useCallback(async (url: string, method: string, body?: unknown) => {
    setActionError(null);
    try {
      const res = await fetch(url, {
        method,
        headers: { "Content-Type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      if (res.ok) return res;
      if (res.status === 409) {
        setActionError(t("The carousel changed elsewhere. Reload it before trying again."));
        return null;
      }
    } catch {
      // HTTP errors and interrupted connections both leave the action pending.
    }
    setActionError(t("Couldn't complete this action. Try again."));
    return null;
  }, [t]);

  const changeSlide = useCallback(async (index: number) => {
    if (index === activeSlide || !(await ready())) return;
    setActiveSlide(index);
  }, [activeSlide, ready]);

  // Commit the entire set against the same version. A failed comparison or
  // write leaves the original dimensions and every slide intact.
  const batch = useCallback(async (aspectRatio: AspectRatio, transform: (s: Slide) => string) => {
    if (!carousel || !(await ready())) return;
    const slides = savedSlides().map(s => ({ id: s.id, expectedHtml: s.html, html: transform(s) }));
    const res = await mutate(`/api/carousels/${id}/reflow`, "PUT", {
      from: carousel.aspectRatio, aspectRatio, slides,
    });
    if (!res) return;
    const updated: Carousel = await res.json();
    readSeq.current++;
    if (hasPending()) {
      setActionError(t("The carousel changed elsewhere. Reload it before trying again."));
      return;
    }
    syncCarousel(updated);
  }, [carousel, id, ready, savedSlides, mutate, syncCarousel, hasPending, t]);

  const handleAspectChange = (ratio: AspectRatio) => {
    if (!carousel || ratio === carousel.aspectRatio) return;
    const from = DIMENSIONS[carousel.aspectRatio];
    const to = DIMENSIONS[ratio];
    const current = carousel.slides;

    setConfirmState({
      open: true,
      title: t("Switch the carousel to {ratio}?", { ratio }),
      description: t("We can rescale the content of the {n} slides to fit the new canvas. It's an approximation: review each slide afterwards. Each one keeps its previous version, so you can go back from “Previous version”.", { n: current.length }),
      confirmLabel: t("Rescale the content"),
      // Nothing is deleted here, and every slide keeps its previous version.
      // The dialog defaults to destructive, so it has to say otherwise.
      variant: "default",
      secondaryLabel: t("Only change the canvas"),
      onSecondary: () => void batch(ratio, s => s.html),
      onConfirm: () => void batch(ratio, s => reflowSlideHtml(s.html, from, to)),
    });
  };

  const creating = useRef(false);
  const addBlank = useCallback(async (item?: DragPayload, content?: string, background = "#ffffff") => {
    if (creating.current || isGenerating) return;
    creating.current = true;
    try {
      if (!(await ready())) return;
      const { width, height } = dimensions;
      const doc = new DOMParser().parseFromString("<div></div>", "text/html");
      const root = getSlideRoot(doc);
      root.style.cssText = `position:relative;width:${width}px;height:${height}px;overflow:hidden`;
      root.style.background = background;
      if (item) {
        const size = item.previewUrl ? await measureImage(item.previewUrl, item.width, height) : item;
        insertSnippet(doc, item.html, { x: width / 2, y: height / 2 }, width, height, size);
      }
      const res = await mutate(`/api/carousels/${id}/slides?audit=0`, "POST", {
        html: content ?? doc.body.innerHTML,
      });
      if (res) await fetchCarousel((await res.json()).id);
    } finally {
      creating.current = false;
    }
  }, [dimensions, id, ready, mutate, fetchCarousel, isGenerating]);

  const handleDeleteSlide = (slideId: string) => {
    if (!carousel) return;
    const index = carousel.slides.findIndex((s) => s.id === slideId);
    setConfirmState({
      open: true,
      title: t("Delete slide {n}?", { n: index + 1 }),
      description: t("This can't be undone from here."),
      onConfirm: async () => {
        if (!(await ready())) return;
        const res = await mutate(`/api/carousels/${id}/slides/${slideId}`, "DELETE");
        if (res) await fetchCarousel();
      },
    });
  };

  const handleDuplicateSlide = async (slideId: string) => {
    if (!(await ready())) return;
    const res = await mutate(`/api/carousels/${id}/slides/${slideId}/duplicate`, "POST");
    if (res) await fetchCarousel((await res.json()).id);
  };

  const handleUndoSlide = async (slideId: string) => {
    if (!(await ready())) return;
    const res = await mutate(`/api/carousels/${id}/slides/${slideId}/undo`, "POST");
    if (res) await fetchCarousel();
  };

  const handleDeleteCarousel = useCallback(() => {
    if (!carousel) return;
    setConfirmState({
      open: true,
      title: t("Delete “{name}”?", { name: carousel.name }),
      description: t("The carousel and all its slides are deleted, for good."),
      onConfirm: async () => {
        if (!(await ready())) return;
        const res = await mutate(`/api/carousels/${id}`, "DELETE");
        if (res) router.push("/");
      },
    });
  }, [carousel, id, router, t, ready, mutate]);

  /* --------------------------------------------- writing into the slide */

  const slideDoc = useCallback((): Document | null => {
    try {
      return iframeRef.current?.contentDocument ?? null;
    } catch {
      return null;
    }
  }, []);

  /** Write one CSS property across the selection as a single undo step. */
  const applyStyle = useCallback(
    (property: string, value: string) => {
      if (selection.length === 0 || slideLocked) return;
      const prop = property.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
      for (const el of selection) {
        if (!isEditableLayer(el)) continue;
        el.style.setProperty(prop, value);
        // A colour alone draws nothing on an element with no border: picking
        // "Borde" in the brand panel and then a swatch looked like a dead
        // button on every shape that did not already have one.
        const win = el.ownerDocument.defaultView;
        if (
          prop === "border-color" &&
          win &&
          Number.parseFloat(win.getComputedStyle(el).borderTopWidth) === 0
        ) {
          el.style.setProperty("border-style", "solid");
          el.style.setProperty("border-width", "2px");
        }
      }
      editor.commit();
    },
    [selection, slideLocked, editor]
  );

  const replaceSlideHtml = useCallback(
    (html: string) => {
      if (!activeSlideId) return void addBlank(undefined, html);
      const doc = slideDoc();
      if (!doc?.body || slideLocked) return;
      setSelection([]);
      doc.body.innerHTML = html;
      setIframeReadyTick((n) => n + 1);
      editor.commit();
    },
    [slideDoc, slideLocked, editor, activeSlideId, addBlank]
  );

  const setSlideBackground = useCallback(
    (css: string) => {
      if (!activeSlideId) return void addBlank(undefined, undefined, css);
      const doc = slideDoc();
      if (!doc?.body || slideLocked) return;
      getSlideRoot(doc).style.background = css;
      editor.commit();
    },
    [slideDoc, slideLocked, editor, activeSlideId, addBlank]
  );

  const replaceImage = useCallback(
    (url: string) => {
      const el = selection.length === 1 ? selection[0] : null;
      if (!el || el.tagName.toLowerCase() !== "img" || slideLocked) return;
      if (isEditableLayer(el)) el.setAttribute("src", url);
      editor.commit();
    },
    [selection, slideLocked, editor]
  );

  // Read back from the DOM rather than holding a copy: the agent and the
  // undo stack both write here, and a mirrored value would go stale.
  const slideBackground = useMemo(() => {
    void editor.mutationTick;
    void iframeReadyTick;
    if (!slideDocument?.body) return "";
    const style = getSlideRoot(slideDocument).style;
    if (style.backgroundImage && !["initial", "none"].includes(style.backgroundImage)) {
      return style.background || style.backgroundImage;
    }
    const color = style.backgroundColor;
    return /^rgb\(/.test(color) ? rgbToHex(color) : color;
  }, [slideDocument, editor.mutationTick, iframeReadyTick]);

  const applyToOtherSlides = useCallback((transform: (html: string) => string) => {
    if (!carousel || isGenerating) return;
    return batch(carousel.aspectRatio, s => s.id === activeSlideId ? s.html : transform(s.html));
  }, [carousel, isGenerating, batch, activeSlideId]);

  const otherCount = (carousel?.slides.length ?? 1) - 1;

  const handleApplyBackgroundToAll = useCallback(() => {
    if (!slideBackground || otherCount < 1) return;
    setConfirmState({
      open: true,
      title: t("Put this background on the other {n} slides?", { n: otherCount }),
      description: t("Each one's background is replaced. Every slide keeps its previous version, so you can undo them one at a time."),
      confirmLabel: t("Apply to all"),
      variant: "default",
      onConfirm: () => {
        applyToOtherSlides((html) => applyBackgroundToHtml(html, slideBackground));
      },
    });
  }, [slideBackground, otherCount, applyToOtherSlides, t]);

  const handleApplyElementToAll = useCallback(() => {
    if (selection.length !== 1 || otherCount < 1) return;
    const markup = stripInspectorAttrs(selection[0].outerHTML);
    setConfirmState({
      open: true,
      title: t("Copy this element to the other {n} slides?", { n: otherCount }),
      description: t("It is added on top of everything, in the same position. Nothing they already have is replaced."),
      confirmLabel: t("Apply to all"),
      variant: "default",
      onConfirm: () => {
        applyToOtherSlides((html) => appendElementToHtml(html, markup));
      },
    });
  }, [selection, otherCount, applyToOtherSlides, t]);

  const swatches = useMemo(
    () => [
      { color: brand.colors.primary, name: t("Primary") },
      { color: brand.colors.secondary, name: t("Secondary") },
      { color: brand.colors.accent, name: t("Accent") },
      { color: brand.colors.background, name: t("Background") },
      { color: brand.colors.surface, name: t("Surface") },
    ],
    [brand.colors, t]
  );

  const brandFonts = useMemo(
    () => [brand.fonts.heading, brand.fonts.body],
    [brand.fonts]
  );

  const saveBrand = useCallback(async (input: BrandConfig) => {
    const next = withBrandDefaults(input);
    const res = await mutate("/api/brand", "PUT", next);
    if (res) setBrand(next);
  }, [mutate]);

  /* ------------------------------------------------------ AI integration */

  const handleBeforeSend = useCallback(async () => {
    // Hand the agent a slide that already contains the manual edits, so its
    // rewrite builds on them instead of racing them.
    await editor.flush();
    genBaseRef.current = Object.fromEntries(savedSlides().map(s => [s.id, s.html]));
  }, [editor, savedSlides]);

  const handleStreamStart = useCallback(() => {
    setIsGenerating(true);
    setSelection([]);
  }, []);

  const handleStreamEnd = useCallback(async () => {
    setIsGenerating(false);
    const base = genBaseRef.current;
    await fetchCarousel();
    if (genBaseRef.current === base) {
      genBaseRef.current = null;
      setGeneratingIds([]);
    }
  }, [fetchCarousel]);

  const handleReorderSlides = async (slideIds: string[]) => {
    if (!(await ready())) return;
    await mutate(`/api/carousels/${id}/slides`, "PUT", { slideIds });
    // A rejected order can mean another tab added a slide. Refresh either way.
    await fetchCarousel();
  };

  const handleAddSlideRequest = useCallback(() => {
    setRailTab("ai");
    setTimeout(() => chatInputRef.current?.focus(), 100);
  }, []);

  const uploadImage = useCallback(async (file: File): Promise<string | null> => {
    const body = new FormData();
    body.append("file", file);
    try {
      const res = await fetch("/api/upload", { method: "POST", body });
      if (!res.ok) return null;
      const data: { url?: string } = await res.json();
      return data.url ?? null;
    } catch {
      return null;
    }
  }, []);

  /* -------------------------------------------------------------- render */

  if (notFound) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3">
        <p className="text-title font-semibold">{t("We couldn't find this carousel")}</p>
        <p className="text-body text-muted-foreground">
          {t("You may have deleted it.")}
        </p>
        <Button variant="outline" asChild>
          <Link href="/">{t("Back to home")}</Link>
        </Button>
      </div>
    );
  }

  if (loadError && !carousel) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3">
        <p role="alert">{t("Couldn't load this carousel.")}</p>
        <Button onClick={() => void fetchCarousel()}>{t("Retry")}</Button>
        <Link href="/">{t("Back to home")}</Link>
      </div>
    );
  }

  if (!carousel) {
    return (
      <div className="flex h-full items-center justify-center">
        <div className="h-8 w-8 animate-spin rounded-full border-2 border-accent border-t-transparent" />
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col">
      <TopBar
        title={carousel.name}
        showBack
        editable
        onBack={async () => {
          if (await ready()) router.push("/");
        }}
        onTitleChange={async (name) => {
          const res = await mutate(`/api/carousels/${id}`, "PUT", { name });
          const current = carouselRef.current;
          if (res && current) setCarousel({ ...current, name });
        }}
      />
      {(editor.saveError || actionError || loadError) && (
        <div role="alert" className="flex shrink-0 items-center gap-3 bg-surface px-4 py-1 text-label text-destructive">
          <span>{editor.saveError || actionError || t("Couldn't load this carousel.")}</span>
          {editor.saveError || !actionError ? (
            <Button size="sm" variant="outline" onClick={() => editor.saveError ? void ready() : void fetchCarousel()}>
              {t("Retry")}
            </Button>
          ) : (
            <IconButton label={t("Close")} size="sm" onClick={() => setActionError(null)}>
              <X className="h-4 w-4" aria-hidden />
            </IconButton>
          )}
        </div>
      )}

      <FullscreenPreview
        open={showFullscreen}
        onOpenChange={setShowFullscreen}
        slides={slides}
        aspectRatio={carousel.aspectRatio}
        activeIndex={activeSlide}
        onActiveChange={changeSlide}
      />

      <ConfirmDialog
        open={confirmState.open}
        onOpenChange={(open) => setConfirmState((s) => ({ ...s, open }))}
        title={confirmState.title}
        description={confirmState.description}
        confirmLabel={confirmState.confirmLabel ?? t("Delete")}
        variant={confirmState.variant ?? "destructive"}
        secondaryLabel={confirmState.secondaryLabel}
        onSecondary={confirmState.onSecondary}
        onConfirm={confirmState.onConfirm}
      />

      <BrandSetup
        open={showBrandSetup}
        onComplete={() => {
          setShowBrandSetup(false);
          fetch("/api/brand")
            .then((r) => r.json())
            .then((b) => setBrand(withBrandDefaults(b)))
            .catch(() => {});
        }}
        initialBrand={brand}
      />

      <div className="editor-workspace relative flex min-h-0 flex-1 overflow-hidden">
        <ToolRail
          active={railTab}
          onActiveChange={setRailTab}
          brand={brand}
          onBrandChange={saveBrand}
          onEditBrand={() => setShowBrandSetup(true)}
          aspectRatio={carousel.aspectRatio}
          canGenerate={canGenerateImages}
          selection={editableSelection}
          onInsert={(item) => {
            if (slideLocked) return;
            if (!activeSlideId) void addBlank(item);
            else setDragItem(item);
            if (window.matchMedia("(max-width: 767px)").matches) setRailTab(null);
          }}
          onUpload={uploadImage}
          onApplyStyle={applyStyle}
          onReplaceSlide={replaceSlideHtml}
          onReplaceImage={replaceImage}
          onBackground={setSlideBackground}
          background={slideBackground}
          carouselId={id}
          engines={engines}
          enginesReady={enginesReady}
          initialMessages={carousel.chatMessages}
          activeSlideId={activeSlideId}
          onReferencesChange={() => void fetchCarousel()}
          templateRevision={templateRevision}
          referenceImages={carousel.referenceImages || []}
          onBeforeSend={handleBeforeSend}
          onStreamStart={handleStreamStart}
          onStreamEnd={handleStreamEnd}
          chatInputRef={chatInputRef}
          onClearSelection={clearSelection}
        />

        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <div className="flex h-11 shrink-0 items-center gap-1 border-b border-border bg-surface pr-2">
            <div className="flex min-w-0 flex-1 items-center gap-2 overflow-x-auto px-2 py-1">
              <IconButton
                className="lg:hidden"
                label={t("Layers and properties")}
                active={showProperties}
                onClick={() => setShowProperties(!showProperties)}
              >
                <Layers className="h-4 w-4" aria-hidden />
              </IconButton>
              <CanvasToolbar
                scale={view.zoom ?? fitScale}
                onZoomTo={zoomTo}
                onZoomBy={zoomBy}
                onFit={fitToScreen}
                canUndo={!slideLocked && editor.canUndo}
                canRedo={!slideLocked && editor.canRedo}
                onUndo={editor.undo}
                onRedo={editor.redo}
                saving={editor.saving}
              />

              <div className="ml-auto flex shrink-0 items-center gap-1">
                <AspectRatioSelector
                  value={carousel.aspectRatio}
                  onChange={handleAspectChange}
                  label={t("Aspect ratio")}
                />
                <IconButton
                  label={t("Full-screen view")}
                  size="sm"
                  disabled={!activeSlideId}
                  onClick={() => setShowFullscreen(true)}
                >
                  <Maximize2 className="h-4 w-4" aria-hidden />
                </IconButton>
                <IconButton
                  label={t("Instagram safe zones")}
                  size="sm"
                  active={showSafeZones}
                  onClick={() => setShowSafeZones(!showSafeZones)}
                >
                  <Grid3X3 className="h-4 w-4" aria-hidden />
                </IconButton>
                <IconButton
                  label={t("Save as template")}
                  size="sm"
                  disabled={!activeSlideId}
                  onClick={async () => {
                    if (!(await ready())) return;
                    const res = await mutate("/api/templates", "POST", { carouselId: id });
                    if (res) setTemplateRevision(n => n + 1);
                    setTemplateStatus(res ? "ok" : "error");
                    window.setTimeout(() => setTemplateStatus(null), 3000);
                  }}
                >
                  <Bookmark className="h-4 w-4" aria-hidden />
                </IconButton>
                {/* This used to fire and say nothing at all. */}
                {templateStatus && (
                  <span
                    role="status"
                    className={cn(
                      "shrink-0 text-label",
                      templateStatus === "ok" ? "text-muted-foreground" : "text-destructive"
                    )}
                  >
                    {templateStatus === "ok"
                      ? t("Saved as template")
                      : t("Couldn't save")}
                  </span>
                )}
                <IconButton
                  label={t("Delete the carousel")}
                  size="sm"
                  onClick={handleDeleteCarousel}
                  className="hover:text-destructive"
                >
                  <Trash2 className="h-4 w-4" aria-hidden />
                </IconButton>
              </div>
            </div>
            <ExportButton
              carouselId={carousel.id}
              slideCount={carousel.slides.length}
              activeSlideId={activeSlideId}
              activeSlideNumber={activeSlide + 1}
              onBeforeExport={editor.flush}
            />
          </div>

          <ContextToolbar
            element={editableSelection.length === 1 ? editableSelection[0] : null}
            selectionCount={editableSelection.length}
            tick={iframeReadyTick + editor.mutationTick}
            onMutate={editor.commit}
            commands={commands}
            enabled={!slideLocked}
            swatches={swatches}
            brandFonts={brandFonts}
            onOpenAdvanced={openAdvanced}
            onOpenImages={() => setRailTab("images")}
            onApplyToAll={otherCount > 0 ? handleApplyElementToAll : undefined}
          />

          {/* Canvas + inspector */}
          <div className="relative flex min-h-0 min-w-0 flex-1">
            <CarouselPreview
              slides={carousel.slides}
              canvasHtml={editor.canvasHtml}
              canvasRevision={editor.canvasRevision}
              onAddBlank={isGenerating ? undefined : () => void addBlank()}
              aspectRatio={carousel.aspectRatio}
              activeIndex={activeSlide}
              onActiveChange={changeSlide}
              showSafeZones={showSafeZones}
              viewportRef={viewportRef}
              scale={view.zoom ?? undefined}
              pan={view.pan}
              onFitScale={onFitScale}
              generating={slideLocked}
              onIframeReady={(iframe) => {
                iframeRef.current = iframe;
                setSlideDocument(iframe.contentDocument);
                setSelection([]);
                setIframeReadyTick((n) => n + 1);
                editor.registerIframe();
              }}
            />
            <aside
              className={cn(
                "w-props max-w-full shrink-0 flex-col border-l border-border bg-surface lg:flex",
                showProperties ? "flex max-lg:absolute max-lg:inset-y-0 max-lg:right-0 max-lg:z-(--z-chrome)" : "hidden"
              )}
              aria-label={t("Layers and properties")}
            >
              <IconButton className="self-end lg:hidden" size="sm" label={t("Close the panel")} onClick={() => setShowProperties(false)}>
                <X aria-hidden className="h-4 w-4" />
              </IconButton>
              <div className="flex max-h-[45%] min-h-0 flex-col">
                <LayersPanel
                  doc={slideDocument}
                  selection={selection}
                  onSelectionChange={setSelection}
                  onCommit={editor.commit}
                  tick={iframeReadyTick + editor.mutationTick}
                  enabled={!slideLocked}
                />
              </div>
              <InspectorPanel
                onClose={clearSelection}
                selectedElement={editableSelection.length === 1 ? editableSelection[0] : null}
                selectionCount={editableSelection.length}
                iframeReadyTick={iframeReadyTick + editor.mutationTick}
                onMutate={editor.commit}
                canRevert={!slideLocked && !!slides[activeSlide]?.previousVersions?.length}
                saveError={!!editor.saveError}
                onUndo={() => activeSlideId && handleUndoSlide(activeSlideId)}
                focus={advanced}
                accent={brand.colors.primary}
                swatches={swatches}
                onUpload={uploadImage}
                saving={editor.saving}
              />
            </aside>
          </div>

          <SlideCanvas
            iframeRef={iframeRef}
            viewportRef={viewportRef}
            dimensions={dimensions}
            enabled={!slideLocked}
            selection={selection}
            onSelectionChange={setSelection}
            dragItem={dragItem}
            onDragResolved={() => setDragItem(null)}
            onCommit={editor.commit}
            iframeReadyTick={iframeReadyTick}
            scale={view.zoom ?? fitScale}
            pan={view.pan}
            onPanTo={panTo}
            onPanBy={panBy}
            onZoomBy={zoomBy}
            onZoomTo={zoomTo}
            onFit={fitToScreen}
            commands={commands}
            onUndo={editor.undo}
            onRedo={editor.redo}
            onUploadImage={uploadImage}
            onApplyElementToAll={otherCount > 0 ? handleApplyElementToAll : undefined}
            onApplyBackgroundToAll={
              otherCount > 0 && slideBackground ? handleApplyBackgroundToAll : undefined
            }
          />

          <CaptionPanel caption={carousel.caption} hashtags={carousel.hashtags} />
        </div>
      </div>

      <SlideFilmstrip
        slides={slides}
        aspectRatio={carousel.aspectRatio}
        activeIndex={activeSlide}
        onActiveChange={changeSlide}
        onDeleteSlide={handleDeleteSlide}
        onDuplicateSlide={handleDuplicateSlide}
        onUndoSlide={handleUndoSlide}
        onAddBlank={() => void addBlank()}
        onAddSlideRequest={enginesReady && engines.some(e => e.available) ? handleAddSlideRequest : undefined}
        onReorderSlides={handleReorderSlides}
        isGenerating={isGenerating}
        generatingIds={generatingIds}
      />
    </div>
  );
}
