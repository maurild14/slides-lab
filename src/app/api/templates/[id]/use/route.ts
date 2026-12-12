import { NextResponse } from "next/server";
import { getTemplate } from "@/lib/templates";
import { createCarousel } from "@/lib/carousels";
import { isAspectRatio } from "@/lib/carousel-validation";
import { MAX_SLIDES } from "@/types/carousel";

export async function POST(
  _request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const template = await getTemplate(id);
  if (!template) {
    return NextResponse.json({ error: "Template not found" }, { status: 404 });
  }

  if (!isAspectRatio(template.aspectRatio) || !Array.isArray(template.slides) ||
      template.slides.length > MAX_SLIDES ||
      template.slides.some(slide => typeof slide?.html !== "string")) {
    return NextResponse.json({ error: "Invalid template" }, { status: 400 });
  }
  const carousel = await createCarousel(
    `${template.name} (from template)`,
    template.aspectRatio,
    template.slides
  );

  return NextResponse.json(carousel, { status: 201 });
}
