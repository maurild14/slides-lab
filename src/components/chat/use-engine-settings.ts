import { useState } from "react";
import type { EngineId, EngineStatus } from "@/lib/agents";

type Usage = { tokens: number; planUsedPct?: number; planLabel?: string };

function readSettings(carouselId: string, engine: EngineId) {
  const suffix = `${carouselId}-${engine}`;
  const model = localStorage.getItem(`chat-model-${suffix}`) ?? "";
  const effort = localStorage.getItem(`chat-effort-${suffix}`) ?? "";
  let usage: Usage = { tokens: 0 };
  try {
    const stored = JSON.parse(localStorage.getItem(`chat-usage-${suffix}`) ?? "null");
    if (typeof stored?.tokens === "number") usage = stored;
  } catch {
    // Ignore a malformed counter without losing the model preference.
  }
  return { model, effort, usage };
}

// The editor mounts a new panel for each loaded carousel. Read both engines'
// settings together so availability changes cannot mix their model or session.
export function useEngineSettings(carouselId: string, engines: EngineStatus[]) {
  const preferenceKey = `chat-engine-${carouselId}`;
  const [preferred, setPreferred] = useState(() => localStorage.getItem(preferenceKey));
  const [settings, setSettings] = useState(() => ({
    claude: readSettings(carouselId, "claude"),
    codex: readSettings(carouselId, "codex"),
  }));
  const available = engines.filter((e) => e.available);
  const engine = available.find((e) => e.id === preferred)?.id ?? available[0]?.id ?? "claude";
  const suffix = `${carouselId}-${engine}`;
  const sessionKey = `chat-session-${suffix}`;

  function changeEngine(next: EngineId) {
    setPreferred(next);
    localStorage.setItem(preferenceKey, next);
  }

  function changeChoice(key: "model" | "effort", value: string) {
    setSettings((prev) => ({
      ...prev,
      [engine]: { ...prev[engine], [key]: value },
    }));
    localStorage.setItem(`chat-${key}-${suffix}`, value);
  }

  function updateUsage(usage: Usage) {
    localStorage.setItem(`chat-usage-${suffix}`, JSON.stringify(usage));
    setSettings((prev) => ({
      ...prev,
      [engine]: { ...prev[engine], usage },
    }));
  }

  function clearSessions() {
    // Include engines that are currently unavailable, too.
    const removed = new Map<string, string>();
    for (const id of Object.keys(settings)) {
      for (const field of ["session", "usage"]) {
        const key = `chat-${field}-${carouselId}-${id}`;
        const value = localStorage.getItem(key);
        if (value !== null) removed.set(key, value);
        localStorage.removeItem(key);
      }
    }
    localStorage.removeItem(`chat-messages-${carouselId}`);
    setSettings((prev) => ({
      claude: { ...prev.claude, usage: { tokens: 0 } },
      codex: { ...prev.codex, usage: { tokens: 0 } },
    }));
    return () => {
      removed.forEach((value, key) => {
        if (localStorage.getItem(key) === null) localStorage.setItem(key, value);
      });
      setSettings(settings);
    };
  }

  return {
    engine,
    ...settings[engine],
    sessionKey,
    changeEngine,
    changeChoice,
    updateUsage,
    clearSessions,
  };
}
