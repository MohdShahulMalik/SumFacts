import { isRetryableExtractionError, readArticleBody } from "../src/services/article.service.js";

describe("readArticleBody", () => {
  const title = "City council considers bridge plan";
  const description = "Read the latest on the city council's bridge proposal and what it could mean for commuters in the surrounding neighborhoods.";

  it("does not substitute a headline or description for the article body", () => {
    expect(readArticleBody({ title, description })).toBeUndefined();
    expect(readArticleBody({ title, description, content: `<h1>${title}</h1><p>${description}</p>` })).toBeUndefined();
    expect(readArticleBody({ title, description, content: `<h1>${title}</h1>` })).toBeUndefined();
  });

  it("keeps a short article body and preserves spaces between blocks", () => {
    expect(readArticleBody({ title, description, content: "<p>The council approved the bridge.</p><p>It opens in May.</p>" }))
      .toBe("The council approved the bridge. It opens in May.");
  });
});

describe("isRetryableExtractionError", () => {
  it("retries timeouts and aborts", () => {
    expect(isRetryableExtractionError(new Error("The user aborted a request."))).toBeTrue();
    const timeout = new Error("timed out");
    timeout.name = "TimeoutError";
    expect(isRetryableExtractionError(timeout)).toBeTrue();
    expect(isRetryableExtractionError(new Error("fetch failed"))).toBeTrue();
  });

  it("retries 5xx publisher errors", () => {
    expect(isRetryableExtractionError(new Error("Request failed with error code 503"))).toBeTrue();
    expect(isRetryableExtractionError(new Error("Request failed with error code 500"))).toBeTrue();
  });

  it("does not retry bot-blocks and missing pages", () => {
    expect(isRetryableExtractionError(new Error("Request failed with error code 403"))).toBeFalse();
    expect(isRetryableExtractionError(new Error("Request failed with error code 404"))).toBeFalse();
    expect(isRetryableExtractionError(new Error("Request failed with error code 429"))).toBeFalse();
  });
});
