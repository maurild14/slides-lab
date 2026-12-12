import { NextResponse } from "next/server";
import { isReflow } from "@/lib/carousel-validation";
import { EditConflict, reflowCarousel } from "@/lib/carousels";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function PUT(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const body: unknown = await request.json().catch(() => null);
  if (!isReflow(body)) {
    return NextResponse.json({ error: "Invalid reflow" }, { status: 400 });
  }
  try {
    const carousel = await reflowCarousel(id, body);
    if (!carousel) {
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }
    return NextResponse.json(carousel);
  } catch (error) {
    if (error instanceof EditConflict) {
      return NextResponse.json({ error: error.message }, { status: 409 });
    }
    return NextResponse.json({ error: "Could not save carousel" }, { status: 500 });
  }
}
