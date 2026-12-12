import { useEffect, useRef, useState } from "react";
import { useT } from "@/components/locale-provider";
import { stripInspectorAttrs } from "@/lib/inspector-utils";
import type { ChatMessage as Message } from "@/types/carousel";
import type { EngineStatus } from "@/lib/agents";
import type { ChatAttachment } from "./ChatInput";
import { useEngineSettings } from "./use-engine-settings";
import { readChatStream } from "./read-chat-stream";

export interface ConversationProps {
  carouselId: string;
  initialMessages?: Message[];
  engines: EngineStatus[];
  enginesReady?: boolean;
  onBeforeSend?: () => Promise<void>;
  onStreamStart?: () => void;
  onStreamEnd?: () => void;
  context?: { label: string; element: HTMLElement; slideId: string } | null;
}

async function persist(carouselId: string, messages: Message[]): Promise<boolean> {
  const body = JSON.stringify(
    messages.length ? { chatMessages: messages } : { chatMessages: [], chatSessionId: null }
  );
  try {
    const res = await fetch(`/api/carousels/${carouselId}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body,
      // A reload immediately after Clear must not cancel the write.
      // Larger logs can exceed the browser's 64 KiB keepalive quota.
      keepalive: new Blob([body]).size < 64 * 1024,
    });
    return res.ok;
  } catch {
    return false;
  }
}

export function useConversation({
  carouselId,
  initialMessages,
  engines,
  enginesReady = true,
  onBeforeSend,
  onStreamStart,
  onStreamEnd,
  context,
}: ConversationProps) {
  const t = useT();
  // The editor already loaded the history. Never write on mount or refetch
  // the carousel here: a failed second read used to wipe the log on disk.
  const [messages, setMessages] = useState<Message[]>(() => initialMessages ?? []);
  const [phase, setPhase] = useState<"idle" | "saving" | "streaming">("idle");
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<{ text: string; at: number } | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const settings = useEngineSettings(carouselId, engines);
  const { engine, model, effort, sessionKey } = settings;
  const disabled = !enginesReady || phase !== "idle";

  useEffect(() => () => abortRef.current?.abort(), []);

  async function clear() {
    if (disabled) return;
    setPhase("saving");
    setError(null);
    // Forget sessions synchronously so even an immediate reload starts fresh.
    const restoreSessions = settings.clearSessions();
    if (await persist(carouselId, [])) {
      setMessages([]);
    } else {
      restoreSessions();
      setError(t("Couldn't clear the conversation."));
    }
    setPhase("idle");
  }

  async function send(message: string, attachments: ChatAttachment[], accepted: () => void) {
    if (disabled || !engines.some((e) => e.available)) return;
    setError(null);
    setPhase("saving");
    const controller = new AbortController();
    abortRef.current = controller;
    try {
      await onBeforeSend?.();
    } catch {
      abortRef.current = null;
      setPhase("idle");
      setError(t("Couldn't save your changes. Your message wasn't sent."));
      return;
    }
    if (controller.signal.aborted) return;
    if (context && (!context.element.isConnected || !context.element.ownerDocument.defaultView)) {
      abortRef.current = null;
      setPhase("idle");
      setError(t("The selection changed. Select the element again."));
      return;
    }

    // Read the markup after the editor has flushed, before the selection is
    // cleared by onStreamStart. Identical elements can exist on other slides.
    const outgoing = context
      ? `Work on this element of slide ${context.slideId}:\n\n\`\`\`html\n${stripInspectorAttrs(context.element.outerHTML)}\n\`\`\`\n\n${message}`
      : message;

    const user: Message = {
      id: crypto.randomUUID(),
      role: "user",
      content: message,
      attachments: attachments.length ? attachments : undefined,
    };
    const turn = [...messages, user];
    const assistant: Message = { id: crypto.randomUUID(), role: "assistant", content: "" };
    accepted();
    setPhase("streaming");
    onStreamStart?.();
    setMessages([...turn, assistant]);

    // Keep the user's message safe during a long run. Serialize the final
    // write behind this one so it cannot be overwritten by a slow request.
    const userSaved = persist(carouselId, turn);
    let accumulated = "";
    let usage = settings.usage;
    try {
      const response = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          message: outgoing,
          sessionId: localStorage.getItem(sessionKey),
          carouselId,
          engine,
          model,
          effort,
          attachments,
        }),
        signal: controller.signal,
      });
      if (!response.ok) {
        const err = await response.json().catch(() => ({}));
        throw new Error(err.error || t("Couldn't connect to the AI engine."));
      }

      await readChatStream(response, (data) => {
        if (typeof data.sessionId === "string" && data.sessionId) {
          localStorage.setItem(sessionKey, data.sessionId);
        }
        if (typeof data.error === "string") {
          setError(typeof data.stderr === "string" ? `${data.error} — ${data.stderr}` : data.error);
        } else if (data.type === "usage") {
          // Some CLIs report a running total, others a per-turn increment.
          usage = {
            tokens: typeof data.totalTokens === "number"
              ? data.totalTokens
              : usage.tokens + (typeof data.tokens === "number" ? data.tokens : 0),
            planUsedPct: typeof data.planUsedPct === "number" ? data.planUsedPct : usage.planUsedPct,
            planLabel: typeof data.planLabel === "string" ? data.planLabel : usage.planLabel,
          };
          settings.updateUsage(usage);
        } else if (data.type === "status" && typeof data.text === "string") {
          const text = data.text;
          const at = Date.now();
          setStatus((prev) => prev?.text === text ? prev : { text, at });
        } else if ((data.type === "token" || data.type === "result") && typeof data.text === "string") {
          accumulated = data.type === "result" ? data.text : accumulated + data.text;
          setStatus(null);
          setMessages([...turn, { ...assistant, content: accumulated }]);
        }
      });
    } catch (err) {
      if (!controller.signal.aborted) {
        setError(err instanceof Error ? err.message : t("An unexpected error occurred"));
      }
    } finally {
      // An SSE error ends normally, unlike a failed fetch or an abort.
      // Keep partial text in all three cases, never an empty assistant.
      const settled = accumulated.trim() ? [...turn, { ...assistant, content: accumulated }] : turn;
      setMessages(settled);
      setPhase("saving");
      setStatus(null);
      abortRef.current = null;
      onStreamEnd?.();
      const saved = await userSaved;
      if ((settled !== turn || !saved) && !(await persist(carouselId, settled))) {
        const failure = t("Couldn't save the conversation.");
        setError((previous) => previous ? `${previous} ${failure}` : failure);
      }
      setPhase("idle");
    }
  }

  return {
    messages,
    status,
    error,
    settings,
    disabled,
    isStreaming: phase === "streaming",
    clear,
    send,
    stop: () => abortRef.current?.abort(),
  };
}
