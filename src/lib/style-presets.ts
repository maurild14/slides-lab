import { ABORT_WRITE, mutateData, readDataSafe } from "./data";
import { generateId, now } from "./utils";
import type { StylePreset, StylePresetsData } from "@/types/style-preset";

const FILE = "style-presets.json";

async function load(): Promise<StylePresetsData> {
  return readDataSafe<StylePresetsData>(FILE, { presets: [] });
}

export async function listPresets(): Promise<StylePreset[]> {
  const data = await load();
  return data.presets;
}

export async function getPreset(id: string): Promise<StylePreset | null> {
  const data = await load();
  return data.presets.find((p) => p.id === id) ?? null;
}

export async function createPreset(
  params: Omit<StylePreset, "id" | "createdAt">
): Promise<StylePreset> {
  const preset: StylePreset = {
    ...params,
    id: generateId(),
    createdAt: now(),
  };
  await mutateData<StylePresetsData, void>(FILE, { presets: [] }, (data) => {
    data.presets.push(preset);
  });
  return preset;
}

export async function deletePreset(id: string): Promise<boolean> {
  const deleted = await mutateData<StylePresetsData, boolean>(FILE, { presets: [] }, (data) => {
    const idx = data.presets.findIndex((p) => p.id === id);
    if (idx === -1) return ABORT_WRITE;
    data.presets.splice(idx, 1);
    return true;
  });
  return deleted === true;
}
