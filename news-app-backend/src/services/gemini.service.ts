import axios from "axios";
import { httpsAgent } from "../config/app-config.js";
import { ExtractedArticle, SummarizedArticle } from "../types.js";
import { logger } from "../logger.js";
import { describeHttpError } from "../http-error.js";

const PROMPT_PREFIX =
  "Only Summarize the following news article in few concise bullet points(bullet list format) and highlight the main thing at the beggining of the point, give it only 1 concise heading(level 3 heading), your response should contain nothing else: ";

function httpStatus(error: unknown): number | undefined {
  return axios.isAxiosError(error) ? error.response?.status : undefined;
}

async function summarizeOne(article: ExtractedArticle) {
  const request = () =>
    axios.post(
      `https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent?key=${process.env.GOOGLE_API_KEY}`,
      {
        contents: [
          { parts: [{ text: PROMPT_PREFIX + article.text }] },
        ],
        generationConfig: {
          // A heading + a few bullets needs ~a few hundred tokens; capping
          // output bounds worst-case generation time per article.
          maxOutputTokens: 700,
          temperature: 0.3,
        },
      },
      {
        headers: { "Content-Type": "application/json" },
        httpsAgent,
        timeout: 60_000,
      },
    );

  try {
    return await request();
  } catch (error) {
    const status = httpStatus(error);
    // One retry on transient overload/rate-limit; permanent errors fail fast.
    if (status === 429 || (status !== undefined && status >= 500)) {
      await new Promise((resolve) => setTimeout(resolve, 500));
      return request();
    }
    throw error;
  }
}

// Returns summaries paired with their source url. Previously failures were
// dropped from a bare string[], which misaligned summaries with urls (the
// frontend pairs them by index).
export async function summarizeArticles(
  articles: ExtractedArticle[],
): Promise<SummarizedArticle[]> {
  const settled = await Promise.allSettled(
    articles.map((article) => summarizeOne(article)),
  );

  const summarizedArticles: SummarizedArticle[] = [];
  settled.forEach((outcome, index) => {
    if (outcome.status === "rejected") {
      logger.error(
        "Gemini summarize request failed",
        new Error(describeHttpError(outcome.reason)),
        { articleIndex: index },
      );
      return;
    }
    const summary =
      outcome.value.data?.candidates?.[0]?.content?.parts?.[0]?.text;
    if (summary) {
      summarizedArticles.push({ url: articles[index].url, summary });
    } else {
      logger.warn("Gemini returned no summary text", {
        articleIndex: index,
        finishReason:
          outcome.value.data?.candidates?.[0]?.finishReason,
      });
    }
  });

  logger.info("Gemini summarization finished", {
    requested: articles.length,
    succeeded: summarizedArticles.length,
    failed: articles.length - summarizedArticles.length,
  });

  if (summarizedArticles.length === 0 && articles.length > 0) {
    throw new Error(`All ${articles.length} Gemini summarize requests failed`);
  }

  return summarizedArticles;
}
