const generic = new Set([
  "serif", "sans-serif", "monospace", "cursive", "fantasy", "system-ui",
  "inherit", "initial", "unset", "arial", "helvetica", "times new roman",
  "georgia", "verdana", "courier new", "segoe ui",
]);

/** Browser serialization escapes quotes and can fold font-family into font. */
export function extractFontFamilies(html: string): string[] {
  const families = new Set<string>();
  const declarations = /(?:^|[;{'"\s])font(-family)?\s*:\s*([^;}\n<>]+)/gi;
  const source = html.replace(/&quot;|&#34;|&#x22;|&#39;|&apos;|&#x27;/gi, "'");
  for (const [, longhand, value] of source.matchAll(declarations)) {
    const start = longhand ? value : value.match(
      /(?:^|\s)[\d.]+(?:px|pt|em|rem|%|vh|vw)(?:\s*\/\s*[\w.%]+)?\s+(.+)/i
    )?.[1];
    if (!start) continue;
    const list = start.replace(/["']?\s*(?:>|$)[\s\S]*/, "").replace(/\s*!important\s*$/i, "");
    for (const part of list.split(",")) {
      const name = part.trim().replace(/^["']|["']$/g, "").trim();
      if (/^[a-z0-9 ]{1,64}$/i.test(name) && !generic.has(name.toLowerCase())) families.add(name);
    }
  }
  return [...families];
}

export function fontUrl(family: string) {
  return "https://fonts.googleapis.com/css2?family=" +
    encodeURIComponent(family) + ":wght@300;400;500;600;700;800&display=swap";
}
