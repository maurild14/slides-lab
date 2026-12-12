"use client";

import { useState, useRef, useEffect } from "react";
import { ChatMessage } from "./ChatMessage";
import { ChatInput } from "./ChatInput";
import { useConversation, type ConversationProps } from "./use-conversation";
import { ReferenceImages } from "./ReferenceImages";
import { EngineSelector } from "./EngineSelector";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { AlertCircle, Plug } from "lucide-react";
import type { ReferenceImage } from "@/types/carousel";
import { useLocale, useT } from "@/components/locale-provider";

/** ms → "45s" / "3:12", for the how-long-has-this-been-running clock. */
function formatElapsed(ms: number): string {
  const total = Math.floor(ms / 1000);
  if (total < 60) return `${total}s`;
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

/** 21230 -> "21.2k" ("21,2k" in Spanish). The session total is the number people watch. */
function formatTokens(n: number, sep: string): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1).replace(".", sep)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1).replace(".", sep)}k`;
  return String(n);
}

/**
 * Agent status lines arrive in English from the stream parsers ("Writing
 * x.ts…"); only the leading verb is prose, the rest is a path or a route.
 */
const STATUS_VERB = /^(Writing|Viewing|Generating image|Saving image|Searching the web)/;

interface ChatPanelProps extends ConversationProps {
  referenceImages?: ReferenceImage[];
  onReferencesChange?: () => void;
  chatInputRef?: React.RefObject<HTMLTextAreaElement | null>;
  onClearContext?: () => void;
  /** Hosted inside a panel that already draws the title. */
  embedded?: boolean;
  /**
   * The panel stays mounted while another rail tab is open, so a stream in
   * progress survives the switch. This says whether it is on screen.
   */
  visible?: boolean;
}

export function ChatPanel({
  referenceImages = [],
  onReferencesChange,
  chatInputRef,
  onClearContext,
  embedded = false,
  visible = true,
  ...conversation
}: ChatPanelProps) {
  const t = useT();
  const { locale } = useLocale();
  const { carouselId, engines, context } = conversation;
  const {
    messages, isStreaming, disabled, status, error,
    settings, send, stop, clear,
  } = useConversation(conversation);
  const { engine, model, effort, usage } = settings;
  const [now, setNow] = useState(() => Date.now());
  const [confirmClear, setConfirmClear] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const anyEngineAvailable = engines.some((e) => e.available);

  // Auto-scroll to bottom. `visible` is a dependency because a hidden panel
  // has no scrollHeight: without it you come back from another tab to a
  // conversation scrolled to the top.
  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [messages, visible, error]);

  // The stream goes fully silent while the model writes a long slide — 3.9 min
  // on a measured run — so the last status line looks frozen and the run looks
  // dead. A clock is the only thing that separates "slow" from "hung".
  useEffect(() => {
    if (!isStreaming) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [isStreaming]);

  if (!anyEngineAvailable) {
    return (
      <div className="h-full flex flex-col items-center justify-center p-6 text-center">
        <Plug className="h-10 w-10 text-muted-foreground mb-3" />
        <h3 className="font-semibold text-section mb-1">{t("Connect an AI engine")}</h3>
        <p className="text-label text-muted-foreground max-w-[220px] mb-3">
          {t("You need at least one CLI installed to create carousels with AI.")}
        </p>
        <ul className="text-label text-muted-foreground space-y-1.5 text-left">
          {engines.map((e) => (
            <li key={e.id}>
              <span className="font-medium text-foreground">{e.label}</span>
              {e.reason ? ` — ${t(e.reason)}` : ""}
            </li>
          ))}
        </ul>
        <div className="mt-4 flex gap-3 text-label">
          <a
            href="https://docs.anthropic.com/en/docs/claude-code"
            target="_blank"
            rel="noopener noreferrer"
            className="oc-focus rounded text-accent underline underline-offset-4"
          >
            {t("Install Claude")}
          </a>
          <a
            href="https://developers.openai.com/codex/cli"
            target="_blank"
            rel="noopener noreferrer"
            className="oc-focus rounded text-accent underline underline-offset-4"
          >
            {t("Install Codex")}
          </a>
        </div>
      </div>
    );
  }

  // Clearing throws away the conversation *and* the engine's session, and
  // there is no undo for either — so it asks first.
  const clearButton = messages.length > 0 && (
    <button
      type="button"
      onClick={() => setConfirmClear(true)}
      disabled={disabled}
      className="oc-focus cursor-pointer rounded px-1.5 py-0.5 text-micro text-muted-foreground transition-colors hover:text-destructive disabled:cursor-not-allowed disabled:opacity-50"
    >
      {t("Clear the conversation")}
    </button>
  );

  const engineLabel = engines.find((e) => e.id === engine)?.label ?? engine;
  // The plan reads as what is left, because that is the number you act on;
  // the tokens stay a count of what was actually spent. The engine's name is
  // in the selector right above, so the line only needs the two numbers —
  // anything longer wraps to a second row in this column.
  const planLeft =
    usage.planUsedPct === undefined
      ? null
      : Math.max(0, 100 - usage.planUsedPct);
  const usageLine = [
    planLeft !== null &&
      t("Plan {pct}% left", { pct: planLeft.toFixed(planLeft < 10 ? 1 : 0) }) +
        (usage.planLabel ? ` (${usage.planLabel})` : ""),
    usage.tokens > 0 && `${formatTokens(usage.tokens, locale === "es" ? "," : ".")} tokens`,
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <div className="h-full flex flex-col">
      <ConfirmDialog
        open={confirmClear}
        onOpenChange={setConfirmClear}
        title={t("Clear the conversation?")}
        description={t("This carousel's history is deleted and the AI starts with no memory of what was said. The slides are not touched.")}
        confirmLabel={t("Clear")}
        variant="destructive"
        onConfirm={clear}
      />

      <div className="px-4 py-3 border-b border-border">
        {!embedded && (
          <div className="flex items-start justify-between">
            <div>
              <h2 className="text-section font-semibold">{t("AI assistant")}</h2>
              <p className="text-label text-muted-foreground">
                {t("Tell it what carousel you want to build")}
              </p>
            </div>
            {clearButton}
          </div>
        )}
        {embedded && <div className="mb-2 empty:mb-0">{clearButton}</div>}
        <EngineSelector
          engines={engines}
          value={engine}
          onChange={settings.changeEngine}
          model={model}
          onModelChange={(value) => settings.changeChoice("model", value)}
          effort={effort}
          onEffortChange={(value) => settings.changeChoice("effort", value)}
          disabled={disabled}
        />
        {usageLine && (
          <p
            className="mt-2 text-micro text-muted-foreground tabular-nums"
            title={t("{engine} plan: {pct}% left", { engine: engineLabel, pct: planLeft?.toFixed(1) ?? "?" }) +
              (usage.planLabel ? t(" of the {window} window", { window: usage.planLabel }) : "") +
              t(" · {tokens} tokens used in this session", { tokens: usage.tokens.toLocaleString(locale === "es" ? "es-AR" : "en-US") })}
          >
            {usageLine}
          </p>
        )}
      </div>

      <ReferenceImages
        carouselId={carouselId}
        images={referenceImages}
        onImagesChange={onReferencesChange}
      />

      <div ref={scrollRef} className="flex-1 overflow-y-auto">
        {messages.length === 0 && (
          <div className="p-6 text-center text-muted-foreground">
            <p className="mb-1 text-body">{t("No messages yet")}</p>
            <p className="text-label">
              {t("Ask it for a carousel, or select an element and ask it for a change.")}
            </p>
          </div>
        )}
        {messages.map((msg) => (
          <ChatMessage
            key={msg.id}
            role={msg.role}
            content={msg.content}
            attachments={msg.attachments}
            isStreaming={
              isStreaming &&
              msg.role === "assistant" &&
              msg.id === messages[messages.length - 1]?.id
            }
          />
        ))}
        {error && (
          <div
            role="alert"
            className="mx-4 my-2 flex items-start gap-2 rounded-lg bg-destructive/10 p-3 text-label text-destructive"
          >
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
            <span className="min-w-0 break-words">{error}</span>
          </div>
        )}
      </div>

      {isStreaming && status && (
        <div
          className="px-4 py-1.5 border-t border-border flex items-center gap-2 text-label text-muted-foreground"
          aria-live="polite"
        >
          <span
            className="h-1.5 w-1.5 rounded-full bg-accent shrink-0 animate-pulse"
            aria-hidden
          />
          <span className="truncate font-mono">{status.text.replace(STATUS_VERB, (v) => t(v))}</span>
          {now - status.at >= 20_000 && (
            <span className="ml-auto shrink-0 font-mono tabular-nums">
              {formatElapsed(now - status.at)}
            </span>
          )}
        </div>
      )}

      {context && (
        <div className="flex items-center gap-2 border-t border-border bg-accent-soft px-4 py-2">
          <span className="min-w-0 flex-1 truncate text-label text-foreground">
            {t("About:")} <strong className="font-medium">{context.label}</strong>
          </span>
          <button
            type="button"
            onClick={onClearContext}
            className="oc-focus shrink-0 cursor-pointer rounded px-1.5 py-0.5 text-micro text-muted-foreground hover:text-foreground"
          >
            {t("Remove")}
          </button>
        </div>
      )}

      <ChatInput
        onSend={send}
        disabled={disabled}
        isStreaming={isStreaming}
        textareaRef={chatInputRef}
        onStop={stop}
      />
    </div>
  );
}
