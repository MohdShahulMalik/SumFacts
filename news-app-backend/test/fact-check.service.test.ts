import axios from "axios";
import { factCheckClaim } from "../src/services/fact-check.service.js";

const quote = "The first device launched in June 2007.";
const pages = [
  { index: 2, title: "Device", fullurl: "https://en.wikipedia.org/wiki/Device", extract: quote },
  { index: 1, title: "History", fullurl: "https://en.wikipedia.org/wiki/History", extract: "Sales of this device began in June 2007." },
  { index: 3, title: "Unsafe", fullurl: "https://en.wikipedia.org@bad.example/wiki/X", extract: quote },
];
const citation = { source: 2, quote: "device launched in June 2007" };
function response(citations = [citation], finishReason = "STOP", verdict = "True") {
  const text = JSON.stringify({ verdict, citations, url: "https://ignored.example" });
  return { data: { candidates: [{
    finishReason,
    content: { parts: [{ thought: true, text: "hidden" }, { text: text.slice(0, 3) }, { text: text.slice(3) }] },
  }] } };
}

describe("grounded fact checks", () => {
  let get: jasmine.Spy;
  let apiKey: string | undefined;
  beforeEach(() => {
    apiKey = process.env.TAVILY_API_KEY;
    delete process.env.TAVILY_API_KEY;
    get = spyOn(axios, "get");
    get.and.callFake(async (url: string) => ({
      data: url.includes("wikipedia") ? { batchcomplete: true, query: { pages } } : "<rss><channel/></rss>",
    }));
  });
  afterEach(() => {
    if (apiKey === undefined) delete process.env.TAVILY_API_KEY;
    else process.env.TAVILY_API_KEY = apiKey;
  });

  it("assesses Tavily article text and renders only validated source quotes", async () => {
    process.env.TAVILY_API_KEY = "test-key";
    const article = `${quote} The release followed several years of testing.`;
    const url = "https://example.com/history";
    const post: jasmine.Spy = spyOn(axios, "post");
    post.and.callFake(async (target: string) =>
      target === "https://api.tavily.com/search"
        ? { data: { results: [{ title: "Device history", url, raw_content: article }] } }
        : response([{ source: 1, quote: citation.quote }]));
    const first = factCheckClaim("Device launched");
    expect(factCheckClaim("Device launched")).toBe(first);
    const result = await first;
    expect(get).not.toHaveBeenCalled();
    expect(post.calls.count()).toBe(2);
    const input = JSON.parse(post.calls.mostRecent().args[1].contents[0].parts[0].text);
    expect(input.evidence[0].text).toBe(article);
    expect(result.references).toEqual([url]);
    expect(result.assessment).toBe(`**True**\n\n“${quote}” [1]`);
  });

  it("shares only simultaneous identical claims and returns aligned, cited sources", async () => {
    const post = spyOn(axios, "post").and.resolveTo(response([citation, { source: 1, quote: pages[1].extract }]));
    const first = factCheckClaim("Alpha");
    const duplicate = factCheckClaim("Alpha");
    const different = factCheckClaim("Beta");
    expect(duplicate).toBe(first);
    expect(get.calls.count()).toBe(4);
    expect(await first).toEqual({
      assessment: `**True**\n\n“${quote}” [1]\n\n“${pages[1].extract}” [2]`, searchHtml: "",
      references: [pages[0].fullurl, pages[1].fullurl],
      referenceTitles: ["Device — Wikipedia", "History — Wikipedia"],
    });
    await Promise.all([duplicate, different, factCheckClaim("Alpha")]);
    expect(post.calls.count()).toBe(3);
    expect("tools" in (post.calls.first().args[1] as object)).toBeFalse();
  });

  it("uses BBC paragraphs, never headlines, and only fetches allowlisted articles", async () => {
    const url = "https://www.bbc.co.uk/news/articles/abc123";
    const paragraph = "The first device launched in June 2007 after years of testing.";
    const item = (link: string) => `<item><title>Device launched in 2010</title>
      <pubDate>${new Date().toUTCString()}</pubDate><link>${link}</link></item>`;
    get.and.callFake(async (target: string) => {
      if (target.includes("wikipedia")) throw new Error("Unavailable");
      if (target.includes("feeds.bbci")) return {
        data: `<rss><channel>${item("https://bad.example")}${item(url)}</channel></rss>`,
      };
      return { data: `<article><h1>Device launched in 2010</h1><p>${paragraph}</p></article>` };
    });
    const post = spyOn(axios, "post").and.resolveTo(response([{ source: 1, quote: citation.quote }]));
    const result = await factCheckClaim("Device launched");
    expect(get.calls.count()).toBe(3);
    expect(get.calls.mostRecent().args[0]).toBe(url);
    expect(JSON.stringify(post.calls.first().args[1])).not.toContain("2010");
    expect(result.references).toEqual([url]);
    expect(result.assessment).toContain(paragraph);
  });

  it("skips generation for empty evidence and distinguishes outages", async () => {
    const post = spyOn(axios, "post");
    get.and.returnValues(Promise.resolve({ data: { batchcomplete: true } }),
      Promise.resolve({ data: "<rss><channel/></rss>" }));
    expect((await factCheckClaim("Unknown")).references).toEqual([]);
    get.and.rejectWith(new Error("Unavailable"));
    await expectAsync(factCheckClaim("Unknown")).toBeRejectedWithError("EVIDENCE_UNAVAILABLE");
    expect(post.calls.count()).toBe(0);
  });

  it("reuses retrieved evidence for one transient provider retry", async () => {
    const post: jasmine.Spy = spyOn(axios, "post");
    post.and.callFake(async () => {
      if (post.calls.count() === 1) throw { isAxiosError: true, response: { status: 503 } };
      return response();
    });
    expect((await factCheckClaim("Alpha")).references.length).toBe(1);
    expect(post.calls.count()).toBe(2);
    expect(get.calls.count()).toBe(2);
  });

  it("discards incomplete and uncited verdicts and releases failed claims", async () => {
    spyOn(axios, "post").and.returnValues(
      Promise.resolve(response([citation], "MAX_TOKENS")),
      Promise.resolve(response([{ source: 3, quote }])),
      Promise.resolve(response([{ source: 2, quote: "This is an invented quote." }])),
      Promise.resolve(response([])),
      Promise.resolve(response([], "STOP", "Insufficient")),
      Promise.resolve(response()),
    );
    await expectAsync(factCheckClaim("Alpha")).toBeRejectedWithError("INCOMPLETE_ASSESSMENT");
    for (let i = 0; i < 4; i++) {
      const result = await factCheckClaim("Alpha");
      expect(result.assessment).toContain("Insufficient evidence");
      expect(result.references).toEqual([]);
    }
    await expectAsync(factCheckClaim("Alpha")).toBeResolved();
  });

  it("classifies provider refusals without leaking the upstream body or retrying", async () => {
    const post = spyOn(axios, "post");
    for (const [status, message, code] of [
      [400, "Search not available on free tier", "UPSTREAM_BILLING_REQUIRED"],
      [429, "free tier quota exceeded", "UPSTREAM_QUOTA"],
      [403, "permission denied", "UPSTREAM_ACCESS_DENIED"],
    ]) {
      post.and.rejectWith({
        isAxiosError: true, response: { status, data: { error: { message: `${message}: private` } } },
      });
      await expectAsync(factCheckClaim("Alpha")).toBeRejectedWith(jasmine.objectContaining({
        code, message: code, status: 503,
      }));
    }
    expect(post.calls.count()).toBe(3);
  });
});
