import { mutateData, readDataSafe } from "./data";
import { now } from "./utils";
import type { BrandConfig } from "@/types/brand";
import { DEFAULT_BRAND, withBrandDefaults } from "@/types/brand";

const FILE = "brand.json";

export async function getBrand(): Promise<BrandConfig> {
  return withBrandDefaults(await readDataSafe<BrandConfig>(FILE, DEFAULT_BRAND));
}

export async function updateBrand(
  updates: Partial<Omit<BrandConfig, "createdAt" | "updatedAt">>
): Promise<BrandConfig> {
  const updated = await mutateData<BrandConfig, BrandConfig>(
    FILE, { ...DEFAULT_BRAND }, (current) => {
      const merged = withBrandDefaults({
        ...current,
        ...updates,
        colors: { ...current.colors, ...updates.colors },
        fonts: { ...current.fonts, ...updates.fonts },
        updatedAt: now(),
        createdAt: current.createdAt || now(),
      });
      return Object.assign(current, merged);
    }
  );
  if (!updated) throw new Error("Brand update aborted");
  return updated;
}

export function isBrandConfigured(brand: BrandConfig): boolean {
  return brand.name.trim().length > 0;
}
