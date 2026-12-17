import axios from "axios";
import { summarizeArticles } from "../src/services/gemini.service.js";

const facts = [
  "The council opened the new bridge on Monday.",
  "The bridge connects Oak Street to the train station.",
  "The project cost $2 million.",
  "The old crossing remains open to pedestrians.",
  "Local bus services will switch to the new route in June.",
];
const article = { url: "https://example.org/bridge", text: facts.join(" ") };
const heading = "Council opens new bridge";
const points = facts.map(text => ({ text, evidence: text }));

function candidate(text: string, finishReason = "STOP") {
  return { data: { candidates: [{ finishReason, content: { parts: [{ text }] } }] } };
}

function complete(count: number) {
  return `### ${heading}\n\n${facts.slice(0, count).map(text => `- ${text}`).join("\n")}`;
}

describe("Gemini summaries", () => {
  it("keeps one fact for a short report and five distinct facts for a fuller report", async () => {
    const brief = { url: "https://example.org/brief", text: facts[0] };
    spyOn(axios, "post").and.returnValues(
      Promise.resolve(candidate(JSON.stringify({ heading, points: points.slice(0, 1) }))),
      Promise.resolve(candidate(JSON.stringify({ heading, points }))),
    );
    expect(await summarizeArticles([brief, article])).toEqual([
      { url: brief.url, summary: complete(1) },
      { url: article.url, summary: complete(5) },
    ]);
  });

  it("strips repeated labels and collapses duplicate facts without padding", async () => {
    spyOn(axios, "post").and.resolveTo(candidate(JSON.stringify({
      heading,
      points: [
        { text: `**Key point:** ${facts[0]}`, evidence: facts[0] },
        { text: `Key point 2: ${facts[0].toUpperCase()}`, evidence: facts[0] },
        { text: `**KEY POINT**: ${facts[1]}`, evidence: facts[1] },
      ],
    })));
    expect(await summarizeArticles([article])).toEqual([{ url: article.url, summary: complete(2) }]);
  });

  it("does not return a point whose evidence is absent from the source", async () => {
    const unsupported = "A train derailed on the bridge the next day.";
    const post = spyOn(axios, "post").and.returnValues(
      Promise.resolve(candidate(JSON.stringify({ heading, points: [{ text: unsupported, evidence: unsupported }] }))),
      Promise.resolve(candidate(JSON.stringify({ heading, points: points.slice(0, 1) }))),
    );
    expect(await summarizeArticles([article])).toEqual([{ url: article.url, summary: complete(1) }]);
    expect(post).toHaveBeenCalledTimes(2);
  });

  it("handles an explicit insufficient-source response without retrying or inventing a summary", async () => {
    const post = spyOn(axios, "post").and.resolveTo(candidate(JSON.stringify({ heading: "", points: [] })));
    expect(await summarizeArticles([{ ...article, text: "Subscribe to continue reading." }])).toEqual([]);
    expect(post).toHaveBeenCalledTimes(1);
  });

  it("retries token-limited responses even when their visible text looks complete", async () => {
    const text = JSON.stringify({ heading, points });
    const post = spyOn(axios, "post").and.returnValues(
      Promise.resolve(candidate(text, "MAX_TOKENS")),
      Promise.resolve({ data: { candidates: [{ finishReason: "STOP", content: {
        parts: [{ thought: true, text: "private" }, { text: text.slice(0, 10) }, { text: text.slice(10) }],
      } }] } }),
    );
    expect(await summarizeArticles([article])).toEqual([{ url: article.url, summary: complete(5) }]);
    expect(post).toHaveBeenCalledTimes(2);
  });

  it("drops repeated partial results without shifting the next article's URL", async () => {
    const post = spyOn(axios, "post").and.returnValues(
      Promise.resolve(candidate("{\"heading\":\"Bridge\"")),
      Promise.resolve(candidate(JSON.stringify({ heading, points }))),
      Promise.resolve(candidate("{\"heading\":\"Bridge\"")),
    );
    const summaries = await summarizeArticles([{ ...article, url: "https://example.org/bad" }, article]);
    expect(summaries).toEqual([{ url: article.url, summary: complete(5) }]);
    expect(post).toHaveBeenCalledTimes(3);
  });

  it("reports a failed model response separately from an insufficient source", async () => {
    spyOn(axios, "post").and.resolveTo(candidate(JSON.stringify({ heading, points: [] })));
    await expectAsync(summarizeArticles([article])).toBeRejectedWithError("No complete summaries could be generated");
  });
});
