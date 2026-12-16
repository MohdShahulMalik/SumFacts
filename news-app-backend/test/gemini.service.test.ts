import axios from "axios";
import { isCompleteSummary, summarizeArticles } from "../src/services/gemini.service.js";

const complete = "### New phone\n\n- **Display:** The screen rolls up.\n- **Launch:** Sales start in June.";
const article = { url: "https://example.org/phone", text: "Phone launch" };

function result(finishReason: string, text: string) {
  return { data: { candidates: [{ finishReason, content: { parts: [{ text }] } }] } };
}

describe("summary integrity", () => {
  it("rejects heading-only cache entries and cut-off bullets", () => {
    expect(isCompleteSummary("### NY")).toBeFalse();
    expect(isCompleteSummary("### OpenAI")).toBeFalse();
    expect(isCompleteSummary(complete + "\n- Sales will")).toBeFalse();
    expect(isCompleteSummary(complete.replace(/^- /gm, "* "))).toBeTrue();
  });

  it("retries token-limited responses even when their visible text looks complete", async () => {
    const post = spyOn(axios, "post").and.returnValues(
      Promise.resolve(result("MAX_TOKENS", complete)),
      Promise.resolve({ data: { candidates: [{ finishReason: "STOP", content: {
        parts: [{ thought: true, text: "private" }, { text: "### New" }, { text: complete.slice(7) }],
      } }] } }),
    );
    expect(await summarizeArticles([article])).toEqual([{ url: article.url, summary: complete }]);
    expect(post).toHaveBeenCalledTimes(2);
  });

  it("drops repeated partial results without shifting the next article's URL", async () => {
    const post = spyOn(axios, "post").and.returnValues(
      Promise.resolve(result("STOP", "### NY")),
      Promise.resolve(result("STOP", complete)),
      Promise.resolve(result("STOP", "### NY")),
    );
    const summaries = await summarizeArticles([{ ...article, url: "https://example.org/bad" }, article]);
    expect(summaries).toEqual([{ url: article.url, summary: complete }]);
    expect(post).toHaveBeenCalledTimes(3);
  });
});
