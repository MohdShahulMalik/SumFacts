import { isRetryableExtractionError } from "../src/services/article.service.js";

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
