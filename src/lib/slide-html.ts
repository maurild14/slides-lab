import type { AspectRatio } from "@/types/carousel";
import { DIMENSIONS } from "@/types/carousel";

import { extractFontFamilies, fontUrl } from "./font-families";
export { extractFontFamilies } from "./font-families";

/** A stable editor iframe must also load families introduced after mount. */
export function updateSlideFonts(doc: Document, html: string) {
  const links = new Set(Array.from(doc.querySelectorAll<HTMLLinkElement>("link[rel=stylesheet]"), link => link.href));
  for (const family of extractFontFamilies(html)) {
    const url = fontUrl(family);
    if (links.has(url)) continue;
    const link = doc.createElement("link");
    link.rel = "stylesheet";
    link.href = url;
    doc.head.appendChild(link);
  }
}

/**
 * Wraps slide body HTML into a full HTML document at the correct dimensions.
 * This is THE shared rendering contract between preview (iframe) and export (Puppeteer).
 */
export function wrapSlideHtml(
  slideHtml: string,
  aspectRatio: AspectRatio,
  options?: { inlineFontCss?: string }
): string {
  const { width, height } = DIMENSIONS[aspectRatio];
  const fontFamilies = extractFontFamilies(slideHtml);

  let fontBlock = "";
  if (options?.inlineFontCss) {
    // For export: use inlined base64 @font-face CSS
    fontBlock = `<style>${options.inlineFontCss}</style>`;
  } else if (fontFamilies.length > 0) {
    // For preview: use Google Fonts CDN link
    fontBlock = fontFamilies
      .map(family => `<link href="${fontUrl(family)}" rel="stylesheet">`)
      .join("\n");
  }

  return `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=${width}, initial-scale=1">
  ${fontBlock}
  <style>
    * { margin: 0; padding: 0; box-sizing: border-box; }
    html, body { width: ${width}px; height: ${height}px; overflow: hidden; }
    /* Grab a vector anywhere in its box, not only on the stroke it painted. */
    svg { pointer-events: all; }
  </style>
</head>
<body>${slideHtml}</body></html>`;
}
