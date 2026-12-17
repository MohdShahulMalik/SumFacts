import axios from "axios";
import dayjs from "dayjs";
import { newsWindow } from "../src/services/news-window.js";
import { parsePublisherFeed } from "../src/services/publisher-feeds.js";
import { fetchArticleUrls } from "../src/services/gnews.service.js";

describe("dated news discovery", () => {
  const feed = { url: "https://indianexpress.com/section/technology/feed/", host: "indianexpress.com", path: "/article/technology/" };
  const item = (url: string, date = "2026-12-17T05:00:00Z") =>
    `<item><link>${url}</link><pubDate>${date}</pubDate></item>`;

  it("uses explicit UTC boundaries, clips today to now, and closes past days", () => {
    expect(newsWindow(dayjs("2026-12-17"), dayjs("2026-12-17T13:00Z"))).toEqual({
      from: "2026-12-17T00:00:00.000Z", to: "2026-12-17T13:00:00.000Z",
    });
    expect(newsWindow(dayjs("2026-12-16"), dayjs("2026-12-17T13:00Z"))).toEqual({
      from: "2026-12-16T00:00:00.000Z", to: "2026-12-16T23:59:59.999Z",
    });
  });

  it("accepts only direct trusted same-category, same-day published links", () => {
    const good = "https://indianexpress.com/article/technology/apple-123/";
    const xml = `<rss><channel>${[
      item(good), item(good),
      item("https://indianexpress.com/article/technology/old/", "2026-12-16T23:59:59Z"),
      item("https://indianexpress.com/article/technology/future/", "2026-12-17T23:00Z"),
      item("https://indianexpress.com/article/technology/undated/", "invalid"),
      item("https://indianexpress.com.evil.test/article/technology/fake/"),
      item("https://indianexpress.com/article/sports/unrelated/"),
      item("http://indianexpress.com/article/technology/insecure/"),
      item("https://user:password@indianexpress.com/article/technology/private/"),
    ].join("")}</channel></rss>`;
    expect(parsePublisherFeed(xml, feed, "2026-12-17T00:00Z", "2026-12-17T13:00Z")).toEqual([good]);
  });

  it("falls back on an empty successful provider response and shares discovery across counts", async () => {
    const url = "https://indianexpress.com/article/technology/real-123/";
    const get = spyOn(axios, "get").and.callFake((async (request: string) => {
      if (request.includes("gnews.io")) return { status: 200, data: { articles: [], totalArticles: 1 } };
      return { status: 200, data: `<rss><channel>${item(url, "2020-01-01T05:00Z")}</channel></rss>` };
    }) as typeof axios.get);
    expect(await fetchArticleUrls(dayjs("2020-01-01"), "technology", 3)).toEqual([url]);
    expect(await fetchArticleUrls(dayjs("2020-01-01"), "technology", 5)).toEqual([url]);
    expect(get.calls.allArgs().filter(([url]) => String(url).includes("gnews.io")).length).toBe(1);
  });

  it("does not disguise provider failures as no stories or retry non-429 errors", async () => {
    const get = spyOn(axios, "get").and.rejectWith(new Error("provider unavailable"));
    await expectAsync(fetchArticleUrls(dayjs("2020-01-02"), "technology", 5)).toBeRejected();
    expect(get).toHaveBeenCalledTimes(1);
  });

  it("rejects an HTML error page instead of treating it as an empty RSS feed", () => {
    expect(() => parsePublisherFeed("<html>Unavailable</html>", feed, "2026-12-17T00:00Z", "2026-12-17T13:00Z")).toThrowError("Invalid publisher RSS");
  });

  it("rejects yesterday's provider articles and reports failed fallback sources", async () => {
    spyOn(axios, "get").and.callFake((async (request: string) => {
      if (request.includes("gnews.io")) return {
        status: 200, data: { articles: [{ url: "https://example.com/old", publishedAt: "2020-01-02T23:59:59Z" }] },
      };
      throw new Error("publisher unavailable");
    }) as typeof axios.get);
    await expectAsync(fetchArticleUrls(dayjs("2020-01-03"), "technology", 5))
      .toBeRejectedWithError("Publisher news sources are temporarily unavailable");
  });
});
