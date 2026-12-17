import {
  startDB,
  closeDB,
  addSummaries,
  getSummaries,
  recExists,
} from "../src/database.js";
import dayjs from "dayjs";
import { NewsSummariesRecord } from "../src/types.js";
import { RecordId } from "surrealdb";
import { SUMMARY_CACHE_VERSION } from "../src/services/summary-format.js";

describe("Database Operations", () => {
  beforeEach(async () => {
    await startDB();
  });

  afterEach(async () => {
    await closeDB();
  });

  it("should add summaries to the database, retrieve them and check for their existence", async () => {
    const day = dayjs("2004-07-17");
    const summaries = [
      "### Bridge opens\n\n- The bridge opened on Monday.",
      "### Council election result\n\n- Congress won the election.",
    ];
    const category = "general";
    const urls = ["https://example.org/bridge", "https://example.org/election"];
    const numNews = 5;

    const result: NewsSummariesRecord = (await addSummaries(
      day,
      summaries,
      urls,
      category,
      numNews,
    )) as NewsSummariesRecord;

    expect(result.id).toEqual(
      new RecordId(
        `summaries-${category}`,
        `${SUMMARY_CACHE_VERSION}-${day.utc().format("YYYY-MM-DD")}-${numNews}`,
      ),
    );
    expect(result.summaries).toEqual(summaries);
    expect(result.urls).toEqual(urls);

    const result2: NewsSummariesRecord = (await getSummaries(
      day,
      category,
      numNews,
    )) as NewsSummariesRecord;

    expect(result2.id).toEqual(
      new RecordId(
        `summaries-${category}`,
        `${SUMMARY_CACHE_VERSION}-${day.utc().format("YYYY-MM-DD")}-${numNews}`,
      ),
    );
    expect(result2.summaries).toEqual(summaries);
    expect(result2.urls).toEqual(urls);

    const result3: boolean = await recExists(day, category, numNews);
    expect(result3).toBeTrue();
  });
});
