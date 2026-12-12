import type { AspectRatio, Carousel, ChatMessage, Slide } from "@/types/carousel";
import { MAX_CHAT_MESSAGES, MAX_VERSIONS } from "@/types/carousel";
import { isUploadImageUrl } from "./upload-paths";

export function isAspectRatio(value: unknown): value is AspectRatio {
  return value === "1:1" || value === "4:5" || value === "9:16";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function isAttachment(value: unknown): boolean {
  return isRecord(value) && typeof value.name === "string" && isUploadImageUrl(value.url);
}

function isChatMessage(value: unknown): value is ChatMessage {
  return isRecord(value) &&
    typeof value.id === "string" && !!value.id.trim() &&
    (value.role === "user" || value.role === "assistant") &&
    typeof value.content === "string" &&
    (value.attachments === undefined ||
      (Array.isArray(value.attachments) && value.attachments.every(isAttachment)));
}

export function isChatHistory(value: unknown): value is ChatMessage[] {
  return Array.isArray(value) && value.every(isChatMessage);
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter(v => typeof v === "string") : [];
}

export function versions(slide: Slide): string[] {
  return strings(slide.previousVersions).slice(-MAX_VERSIONS);
}

export function readableSlide(slide: Slide): Slide {
  return {
    ...slide,
    notes: typeof slide.notes === "string" ? slide.notes : "",
    previousVersions: versions(slide),
  };
}

// Older endpoints accepted arbitrary JSON as a caption, chat content or notes.
// Keep valid entries usable without rewriting any data on a read.
export function readableCarousel(carousel: Carousel): Carousel {
  return {
    ...carousel,
    name: typeof carousel.name === "string" && carousel.name.trim() ? carousel.name : "Untitled",
    aspectRatio: isAspectRatio(carousel.aspectRatio) ? carousel.aspectRatio : "4:5",
    caption: typeof carousel.caption === "string" ? carousel.caption : undefined,
    hashtags: carousel.hashtags === undefined ? undefined : strings(carousel.hashtags),
    tags: strings(carousel.tags),
    designPlan: typeof carousel.designPlan === "string" ? carousel.designPlan : undefined,
    chatSessionId: typeof carousel.chatSessionId === "string" ? carousel.chatSessionId : null,
    referenceImages: Array.isArray(carousel.referenceImages)
      ? carousel.referenceImages.filter(image => isAttachment(image) && typeof image.id === "string")
      : [],
    chatMessages: Array.isArray(carousel.chatMessages)
      ? carousel.chatMessages.filter(isChatMessage).slice(-MAX_CHAT_MESSAGES)
      : undefined,
    slides: carousel.slides.map(readableSlide),
  };
}

export interface Reflow {
  from: AspectRatio;
  aspectRatio: AspectRatio;
  slides: { id: string; expectedHtml: string; html: string }[];
}

export function isReflow(value: unknown): value is Reflow {
  return isRecord(value) && isAspectRatio(value.from) && isAspectRatio(value.aspectRatio) &&
    Array.isArray(value.slides) && value.slides.every(slide =>
      isRecord(slide) && typeof slide.id === "string" &&
      typeof slide.expectedHtml === "string" && typeof slide.html === "string"
    );
}
