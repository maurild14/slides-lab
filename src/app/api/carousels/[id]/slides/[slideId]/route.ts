import { NextResponse } from "next/server";
import { EditConflict, updateSlide, deleteSlide } from "@/lib/carousels";
import { auditForCarousel } from "@/lib/slide-audit";
import { isString, pickFields } from "@/lib/pick-fields";
import type { Slide } from "@/types/carousel";

export async function PUT(
  request: Request,
  { params }: { params: Promise<{ id: string; slideId: string }> }
) {
  const { id, slideId } = await params;
  try {
    // `previousVersions`, `order` and `id` are server-owned.
    const fields = pickFields<Slide & { expectedHtml: string }>(
      await request.json().catch(() => null),
      { html: isString, notes: isString, expectedHtml: isString }
    );
    if (!fields) {
      return NextResponse.json({ error: "Invalid fields" }, { status: 400 });
    }
    const { expectedHtml, ...updates } = fields;
    const slide = await updateSlide(id, slideId, updates, expectedHtml);
    if (!slide) {
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }

    // Opt-in, unlike POST: this is the autosave path. The canvas PUTs on every
    // finished gesture, and launching Chrome on each one would make dragging an
    // element feel broken.
    const audit =
      new URL(request.url).searchParams.get("audit") === "1"
        ? await auditForCarousel(id, slide)
        : {};
    return NextResponse.json({ ...slide, ...audit });
  } catch (error) {
    if (error instanceof EditConflict) {
      return NextResponse.json({ error: error.message }, { status: 409 });
    }
    return NextResponse.json({ error: "Could not save slide" }, { status: 500 });
  }
}

export async function DELETE(
  _request: Request,
  { params }: { params: Promise<{ id: string; slideId: string }> }
) {
  const { id, slideId } = await params;
  const deleted = await deleteSlide(id, slideId);
  if (!deleted) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  return NextResponse.json({ success: true });
}
