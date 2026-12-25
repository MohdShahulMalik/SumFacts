import axios from "axios";
import { load } from "cheerio";
import { httpsAgent } from "../config/app-config.js";

export type Evidence = { title: string; url: string; text: string; published?: string };
const options = {
  httpsAgent, maxRedirects: 0, maxContentLength: 1_500_000,
  headers: { "User-Agent": "SumFacts/1.0 (fact checking; Node.js)" },
};

// Search for the subject independently of potentially incorrect dates and negation.
function keywords(claim: string) {
  const ignore = /^(a|an|the|of|on|is|was|are|were|in|to|has|have|had|for|and|by|as|at|not|never|did|that|it|today|yesterday|this|last|year|month|week|january|february|march|april|may|june|july|august|september|october|november|december|\d+)$/i;
  const words = claim.match(/[\p{L}\p{N}]+/gu) ?? [];
  return [...new Set(words.filter(word => !ignore.test(word) && word.length <= 50))].slice(0, 10);
}

type Page = { title: string; index: number; extract?: string; fullurl: string };

async function tavily(claim: string, apiKey: string): Promise<Evidence[]> {
  const { data } = await axios.post<unknown>("https://api.tavily.com/search", {
    query: claim,
    search_depth: "basic",
    auto_parameters: false,
    max_results: 5,
    include_raw_content: "text",
    include_answer: false,
    include_published_date: true,
  }, {
    httpsAgent,
    headers: { Authorization: `Bearer ${apiKey}` },
    signal: AbortSignal.timeout(8000),
    timeout: 8000,
    maxRedirects: 0,
    maxContentLength: 1_500_000,
  });
  if (!data || typeof data !== "object" || !("results" in data) ||
      !Array.isArray(data.results)) throw new Error("Invalid evidence response");
  const sources: Evidence[] = [];
  const seen = new Set<string>();
  for (const result of data.results.slice(0, 5)) {
    if (!result || typeof result !== "object") continue;
    const { title, url, raw_content: raw, published_date: published } = result;
    if (typeof title !== "string" || !title.trim() ||
        typeof url !== "string" || url.length > 2048 ||
        typeof raw !== "string") continue;
    const parsed = URL.parse(url);
    if (!parsed || !["http:", "https:"].includes(parsed.protocol) ||
        parsed.username || parsed.password) continue;
    parsed.hash = "";
    const link = parsed.href;
    if (seen.has(link)) continue;
    // Never use Tavily's generated answer, headline, or search snippet as evidence.
    const text = raw.replace(/\s+/g, " ").trim().slice(0, 6000);
    if (text.length < 50) continue;
    const date = typeof published === "string" ? Date.parse(published) : NaN;
    sources.push({
      title: title.trim().slice(0, 300), url: link, text,
      ...(Number.isFinite(date) ? { published: new Date(date).toISOString() } : {}),
    });
    seen.add(link);
  }
  return sources;
}

async function encyclopedia(words: string[]): Promise<Evidence[]> {
  const { data } = await axios.get("https://en.wikipedia.org/w/api.php", {
    ...options, signal: AbortSignal.timeout(4000),
    params: {
      action: "query", format: "json", formatversion: 2, generator: "search",
      gsrsearch: words.slice(0, 6).join(" ").slice(0, 180), gsrlimit: 4,
      prop: "extracts|info", inprop: "url", explaintext: 1, exintro: 1, exchars: 1200, exlimit: 4,
    },
  });
  if (!data?.batchcomplete || data.error) throw new Error("Wikipedia unavailable");
  const pages: Page[] = data.query?.pages ?? [];
  return pages.slice(0, 4).sort((a, b) => a.index - b.index).flatMap(page => {
    const text = page.extract?.replace(/\s+/g, " ").trim().slice(0, 1200);
    const url = URL.parse(page.fullurl);
    if (!text || !page.title || !url || url.origin !== "https://en.wikipedia.org" ||
        url.username || url.password || !url.pathname.startsWith("/wiki/")) return [];
    return [{ title: `${page.title} — Wikipedia`, url: url.origin + url.pathname, text }];
  });
}

// RSS is only a discovery index. Only retrieved article paragraphs reach the model.
async function news(words: string[]): Promise<Evidence[]> {
  const signal = AbortSignal.timeout(3500);
  const { data } = await axios.get("https://feeds.bbci.co.uk/news/world/rss.xml", {
    ...options, signal, responseType: "text",
  });
  const $ = load(data, { xml: true });
  if (!$("rss channel").length) throw new Error("News feed unavailable");
  const matches = $("item").toArray().flatMap(item => {
    const title = $(item).find("title").text();
    const url = $(item).find("link").text().split("?")[0];
    const published = Date.parse($(item).find("pubDate").text());
    if (!/^https:\/\/www\.bbc\.co\.uk\/news\/articles\/[a-z0-9]+$/.test(url) ||
        !Number.isFinite(published) || Math.abs(Date.now() - published) > 7 * 86400000) return [];
    const summary = `${title} ${$(item).find("description").text()}`.toLowerCase();
    const score = words.filter(word => word.length >= 3 && summary.includes(word.toLowerCase())).length;
    return score >= Math.min(words.length, 2) ? [{ title, url, published, score }] : [];
  }).sort((a, b) => b.score - a.score);
  const articles = await Promise.allSettled(matches.slice(0, 2).map(async match => {
    const article = await axios.get(match.url, { ...options, signal, responseType: "text" });
    const html = load(article.data);
    const text = html("article p").toArray().map(p => html(p).text().trim())
      .filter(line => line.length >= 50).join(" ").replace(/\s+/g, " ").slice(0, 1800);
    if (!text) throw new Error("Missing article text");
    return { text, title: `${match.title} — BBC News`, url: match.url,
      published: new Date(match.published).toISOString() };
  }));
  if (articles.length && articles.every(item => item.status === "rejected")) throw new Error("News unavailable");
  return articles.flatMap(item => item.status === "fulfilled" ? [item.value] : []);
}

export async function retrieveEvidence(claim: string): Promise<Evidence[] | undefined> {
  const words = keywords(claim);
  if (!words.length) return [];
  const apiKey = process.env.TAVILY_API_KEY?.trim();
  if (apiKey) {
    try {
      const sources = await tavily(claim, apiKey);
      if (sources.length) return sources;
    } catch {
      // Axios errors contain the key and claim. Fall back without logging them.
    }
  }
  const results = await Promise.allSettled([encyclopedia(words), news(words)]);
  const sources = results.flatMap(result => result.status === "fulfilled" ? result.value : []);
  if (!sources.length && results.some(result => result.status === "rejected")) return undefined;
  return sources;
}
