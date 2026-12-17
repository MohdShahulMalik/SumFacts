export const SUMMARY_CACHE_VERSION = "source-v2";

const pointLabel = /^(?:(\*{1,2}|_{1,2})key\s+points?(?:\s+\d+)?(?:\s*:\1|\1\s*:)|key\s+points?(?:\s+\d+)?\s*:)\s*/i;

export function formatSummary(heading: string, points: string[]): string | undefined {
  const title = heading.trim();
  if (!title || /[\r\n]/.test(title)) return;

  const bullets = new Map<string, string>();
  for (const point of points) {
    const text = point.trim().replace(/^(?:[-*+]|\d+[.)])\s+/, "").replace(pointLabel, "").trim();
    if (text === "") continue;
    if (/[\r\n]/.test(text) || !/[.!?]["'’”)*]*$/.test(text) || /\.{3}["'’”)*]*$/.test(text)) return;
    const key = text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
    if (key && !bullets.has(key)) bullets.set(key, text);
  }
  if (!bullets.size) return;

  return `### ${title}\n\n${[...bullets.values()].map(text => `- ${text}`).join("\n")}`;
}

export function isCompleteSummary(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const [heading, separator, ...bullets] = value.split("\n");
  return heading.startsWith("### ") && separator === "" &&
    bullets.every(line => line.startsWith("- ")) &&
    formatSummary(heading.slice(4), bullets.map(line => line.slice(2))) === value;
}

export function isValidSummaryBatch(summaries: unknown, urls: unknown): boolean {
  return Array.isArray(summaries) && Array.isArray(urls) &&
    summaries.length === urls.length && summaries.every(isCompleteSummary) &&
    urls.every(url => typeof url === "string" && /^https?:\/\/\S+$/i.test(url) && URL.canParse(url));
}
