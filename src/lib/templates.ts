import { ABORT_WRITE, mutateData, readDataSafe } from "./data";
import { generateId, now } from "./utils";
import type { Template, TemplatesData } from "@/types/template";
import type { Carousel } from "@/types/carousel";

const FILE = "templates.json";

async function load(): Promise<TemplatesData> {
  return readDataSafe<TemplatesData>(FILE, { templates: [] });
}

export async function listTemplates(): Promise<Template[]> {
  const data = await load();
  return data.templates;
}

export async function getTemplate(id: string): Promise<Template | null> {
  const data = await load();
  return data.templates.find((t) => t.id === id) ?? null;
}

export async function saveAsTemplate(
  carousel: Carousel,
  name?: string,
  description?: string
): Promise<Template> {
  const template: Template = {
    id: generateId(),
    name: name || carousel.name,
    description: description || `Template from ${carousel.name}`,
    aspectRatio: carousel.aspectRatio,
    slides: carousel.slides.map(({ id, html, order, notes }) => ({
      id,
      html,
      order,
      notes,
    })),
    tags: carousel.tags,
    createdAt: now(),
  };
  await mutateData<TemplatesData, void>(FILE, { templates: [] }, (data) => {
    data.templates.push(template);
  });
  return template;
}

export async function deleteTemplate(id: string): Promise<boolean> {
  const deleted = await mutateData<TemplatesData, boolean>(FILE, { templates: [] }, (data) => {
    const idx = data.templates.findIndex((t) => t.id === id);
    if (idx === -1) return ABORT_WRITE;
    data.templates.splice(idx, 1);
    return true;
  });
  return deleted === true;
}
