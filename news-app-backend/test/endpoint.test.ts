import dayjs from "dayjs";
import { isValidSummaryBatch } from "../src/services/summary-format.js";

jasmine.DEFAULT_TIMEOUT_INTERVAL = 100000; // Set the default timeout to 10 seconds

describe("API Endpoint Tests", () => {
    it("Should ping with status 200 and return a valid response", async () => {
        const response = await fetch("http://localhost:5000/news-summaries/:health", {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
            },
            body: JSON.stringify({
                day: dayjs().toISOString(),
                numNews: 5
            }),
        });

        expect(response.status).toBe(200);
    
        const data =  await response.json();
        expect(isValidSummaryBatch(data.summarizedArticles, data.urls)).toBeTrue();
        expect(data.summarizedArticles.length).toBeLessThanOrEqual(5);
    });
});
