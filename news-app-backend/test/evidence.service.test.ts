import axios from "axios";
import { retrieveEvidence } from "../src/services/evidence.service.js";

const article = "The first device launched in June 2007 after several years of development.";
const valid = {
  title: "Device history", url: "https://example.com/history",
  raw_content: article, published_date: "2026-12-20",
};

describe("Tavily evidence retrieval", () => {
  let apiKey: string | undefined;
  let post: jasmine.Spy;
  let get: jasmine.Spy;
  beforeEach(() => {
    apiKey = process.env.TAVILY_API_KEY;
    process.env.TAVILY_API_KEY = "test-key";
    post = spyOn(axios, "post");
    get = spyOn(axios, "get");
    get.and.callFake(async (url: string) => ({
      data: url.includes("wikipedia") ? { batchcomplete: true } : "<rss><channel/></rss>",
    }));
  });
  afterEach(() => {
    if (apiKey === undefined) delete process.env.TAVILY_API_KEY;
    else process.env.TAVILY_API_KEY = apiKey;
  });

  it("requests basic search with server-side auth and bounded raw text, not generated answers", async () => {
    post.and.resolveTo({ data: { answer: "Do not use this.", results: [valid] } });
    expect(await retrieveEvidence("Device launched")).toEqual([{
      title: valid.title, url: valid.url, text: article, published: "2026-12-20T00:00:00.000Z",
    }]);
    expect(get).not.toHaveBeenCalled();
    expect(post.calls.count()).toBe(1);
    expect(post.calls.first().args).toEqual([
      "https://api.tavily.com/search",
      jasmine.objectContaining({
        query: "Device launched", search_depth: "basic", auto_parameters: false,
        max_results: 5, include_raw_content: "text", include_answer: false,
        include_published_date: true,
      }),
      jasmine.objectContaining({
        headers: { Authorization: "Bearer test-key" }, timeout: 8000,
        maxRedirects: 0, maxContentLength: 1_500_000,
      }),
    ]);
  });

  it("rejects malformed sources, unsafe links, snippets and duplicate URLs", async () => {
    post.and.resolveTo({ data: { results: [
      null,
      { ...valid, url: "javascript:alert(1)" },
      { ...valid, url: "https://user:password@example.com/history" },
      { ...valid, raw_content: null, content: article },
      valid,
    ] } });
    expect((await retrieveEvidence("Device"))?.map(source => source.url)).toEqual([valid.url]);
    post.and.resolveTo({ data: { results: [
      valid, { ...valid, url: `${valid.url}#section` },
      { ...valid, title: " " }, { ...valid, url: "not a URL" },
      { ...valid, raw_content: "Headline only." },
    ] } });
    expect((await retrieveEvidence("Device"))?.length).toBe(1);
    expect(get).not.toHaveBeenCalled();
  });

  it("bounds result count and text, normalizes whitespace and omits invalid dates", async () => {
    post.and.resolveTo({ data: { results: Array.from({ length: 10 }, (_, i) => ({
      ...valid, url: `https://example.com/${i}`, title: "x".repeat(400),
      raw_content: ` ${article}\n\n${"More article text. ".repeat(1000)}`,
      published_date: "not a date",
    })) } });
    const sources = await retrieveEvidence("Device");
    expect(sources?.length).toBe(5);
    for (const source of sources ?? []) {
      expect(source.text.length).toBe(6000);
      expect(source.text).not.toContain("\n");
      expect(source.title.length).toBe(300);
      expect(source.published).toBeUndefined();
    }
  });

  it("falls back without retrying Tavily on quota, auth, server and timeout failures", async () => {
    for (const error of [
      { response: { status: 432 } }, { response: { status: 429 } },
      { response: { status: 401 } }, { response: { status: 503 } },
      { code: "ECONNABORTED" },
    ]) {
      post.and.rejectWith(error);
      expect(await retrieveEvidence("Device")).toEqual([]);
    }
    expect(post.calls.count()).toBe(5);
    expect(get.calls.count()).toBe(10);
  });

  it("falls back for empty, missing article text or malformed responses", async () => {
    for (const data of [
      null, {}, { results: "invalid" }, { results: [] },
      { results: [{ ...valid, raw_content: null }] },
    ]) {
      post.and.resolveTo({ data });
      expect(await retrieveEvidence("Device")).toEqual([]);
    }
    expect(get.calls.count()).toBe(10);
  });

  it("uses fallback evidence after a Tavily failure", async () => {
    post.and.rejectWith(new Error("Unavailable"));
    get.and.callFake(async (url: string) => ({
      data: url.includes("wikipedia") ? {
        batchcomplete: true, query: { pages: [{
          title: "Device", index: 1, fullurl: "https://en.wikipedia.org/wiki/Device", extract: article,
        }] },
      } : "<rss><channel/></rss>",
    }));
    expect((await retrieveEvidence("Device"))?.[0].url).toBe("https://en.wikipedia.org/wiki/Device");
  });

  it("distinguishes a total outage from successful retrieval with no evidence", async () => {
    post.and.rejectWith(new Error("Unavailable"));
    get.and.rejectWith(new Error("Unavailable"));
    expect(await retrieveEvidence("Device")).toBeUndefined();
    post.and.resolveTo({ data: { results: [valid] } });
    expect((await retrieveEvidence("Device"))?.length).toBe(1);
  });

  it("skips Tavily without a configured key and skips all retrieval for empty keywords", async () => {
    delete process.env.TAVILY_API_KEY;
    expect(await retrieveEvidence("Device")).toEqual([]);
    expect(post).not.toHaveBeenCalled();
    get.calls.reset();
    expect(await retrieveEvidence("the is 2007")).toEqual([]);
    expect(get).not.toHaveBeenCalled();
  });
});
