import axios from "axios";
import { load } from "cheerio";
import { Dayjs } from "dayjs";
import { httpsAgent } from "../config/app-config.js";
import { logger } from "../logger.js";
import { newsWindow } from "./news-window.js";

type Feed = { url: string; host: string; path: string };
const indianExpress = (section: string): Feed => ({
  url: `https://indianexpress.com/section/${section}/feed/`,
  host: "indianexpress.com",
  path: `/article/${section.split("/")[0]}/`,
});
const hindu = (section: string): Feed => ({
  url: `https://www.thehindu.com/${section}/feeder/default.rss`,
  host: "www.thehindu.com",
  path: `/${section}/`,
});
const feeds: Record<string, Feed[]> = {
  general: [indianExpress("india"), hindu("news/national")],
  nation: [indianExpress("india"), hindu("news/national")],
  world: [indianExpress("world"), hindu("news/international")],
  business: [indianExpress("business"), hindu("business")],
  technology: [indianExpress("technology"), hindu("sci-tech/technology")],
  sports: [indianExpress("sports"), hindu("sport")],
  science: [indianExpress("technology/science"), hindu("sci-tech/science")],
  health: [indianExpress("lifestyle/health"), hindu("sci-tech/health")],
};

export function parsePublisherFeed(xml: string, feed: Feed, from: string, to: string): string[] {
  const $ = load(xml, { xmlMode: true });
  if (!$("rss > channel").length) throw new Error("Invalid publisher RSS");
  const urls = new Set<string>();
  $("item").slice(0, 250).each((_index, item) => {
    const published = Date.parse($(item).find("pubDate").first().text());
    if (!Number.isFinite(published) || published < Date.parse(from) || published > Date.parse(to)) return;
    try {
      const url = new URL($(item).find("link").first().text().trim());
      if (url.protocol !== "https:" || url.hostname !== feed.host ||
          !url.pathname.startsWith(feed.path) || url.username || url.password || url.port) return;
      // These sections share a technology/lifestyle prefix with unrelated sections.
      if (feed.url.includes("/technology/science/") && !url.pathname.startsWith("/article/technology/science/")) return;
      if (feed.url.includes("/lifestyle/health/") && !url.pathname.startsWith("/article/lifestyle/health/")) return;
      url.hash = "";
      url.search = "";
      urls.add(url.href);
    } catch { /* Ignore malformed publisher links. */ }
  });
  return [...urls];
}

export async function fetchPublisherUrls(day: Dayjs, category: string, limit: number): Promise<string[]> {
  const { from, to } = newsWindow(day);
  const results = await Promise.all((feeds[category] ?? []).map(async (feed) => {
    try {
      const response = await axios.get<string>(feed.url, {
        httpsAgent, timeout: 8_000, maxContentLength: 2_000_000,
        maxRedirects: 0, responseType: "text",
      });
      const urls = parsePublisherFeed(response.data, feed, from, to);
      logger.info("Publisher feed checked", { category, host: feed.host, usable: urls.length, from, to });
      return urls;
    } catch {
      // Never log request objects or credential-bearing upstream errors.
      logger.warn("Publisher feed unavailable", { category, host: feed.host });
      return null;
    }
  }));
  if (results.length && results.every((result) => result === null)) {
    throw new Error("Publisher news sources are temporarily unavailable");
  }
  return [...new Set(results.flatMap((result) => result ?? []))].slice(0, limit);
}
