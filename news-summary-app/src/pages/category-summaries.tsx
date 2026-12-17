import dayjs from "dayjs";
import { Fragment, useEffect, useState } from "react";
import { useParams } from "react-router-dom";
import styles from "../styles/category-summaries.module.scss";
import advancedFormat from "dayjs/plugin/advancedFormat.js";
import ReactMarkdown from "react-markdown";
import previousDayBtn from "../assets/left.webp";
import nextDayBtn from "../assets/right.webp";
import LoadingSkeleton from "../components/loading-skeleton";

dayjs.extend(advancedFormat);

type SummariesResponse = {
  summarizedArticles: string[];
  urls: string[];
  insufficientSourceContent?: true;
};

export default function CategorySummaries() {
  let { category } = useParams();
  category = category as string;
  const [currentDaySummaries, setCurrentDaySummaries] = useState<string[]>([]);
  const [currentDayUrls, setCurrentDayUrls] = useState<string[]>([]);
  const [previousDaySummaries, setPreviousDaySummaries] = useState<string[]>([]);
  const [previousDayUrls, setPreviousDayUrls] = useState<string[]>([]);
  const [date, setDate] = useState(dayjs());
  const [loadError, setLoadError] = useState<string | null>(null);
  const [insufficientSourceContent, setInsufficientSourceContent] = useState(false);
  // True once both day requests have settled (success or failure), so an
  // empty-but-successful response can show the no-articles state instead
  // of the loading skeleton forever.
  const [loaded, setLoaded] = useState(false);

  // Current day first, matching the previous render order.
  const summaries = [...currentDaySummaries, ...previousDaySummaries];
  const urls = [...currentDayUrls, ...previousDayUrls];

  useEffect(() => {
    const controller = new AbortController();
    setCurrentDaySummaries([]);
    setCurrentDayUrls([]);
    setPreviousDaySummaries([]);
    setPreviousDayUrls([]);
    setLoadError(null);
    setInsufficientSourceContent(false);
    setLoaded(false);

    const previouosDate = date.subtract(1, "day").toISOString();
    const currentDate = date.toISOString();

    const fetchSummaries = (day: string, numNews: number, label: string) =>
      fetch(`/news-summaries/${category}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ day, numNews }),
        signal: controller.signal,
      }).then(async (res): Promise<SummariesResponse> => {
        if (!res.ok) {
          const body = await res.text().catch(() => "(unreadable body)");
          console.error(
            `[summaries] ${label} request failed: status=${res.status} category=${category} day=${day} numNews=${numNews} body=${body}`,
          );
          throw new Error(`${label} summaries request failed with status ${res.status}`);
        }
        return res.json();
      });

    // Fetch both days in parallel and render each as it arrives. The backend
    // spaces out its GNews calls (and dedupes/caches repeats), so parallel
    // requests here no longer risk the per-second GNews limit — previously
    // the page waited for the slower of two sequential pipelines.
    let settled = 0;
    const onSettled = () => {
      if (controller.signal.aborted) return;
      settled++;
      if (settled === 2) setLoaded(true);
    };
    const onFailure = (error: unknown) => {
      if (controller.signal.aborted) return;
      console.error(
        `[summaries] failed to load summaries for ${category}:`,
        error instanceof Error ? error.message : error,
      );
      // One failed day must remain visible even if the other day succeeds.
      setLoadError(
        error instanceof Error ? error.message : "Failed to load summaries",
      );
    };

    fetchSummaries(previouosDate, 10, "previous-day")
      .then((previousDayNews) => {
        if (controller.signal.aborted) return;
        setPreviousDaySummaries(previousDayNews.summarizedArticles ?? []);
        setPreviousDayUrls(previousDayNews.urls ?? []);
        if (previousDayNews.insufficientSourceContent) setInsufficientSourceContent(true);
      })
      .catch(onFailure)
      .finally(onSettled);

    fetchSummaries(currentDate, 5, "current-day")
      .then((currentDayNews) => {
        if (controller.signal.aborted) return;
        setCurrentDaySummaries(currentDayNews.summarizedArticles ?? []);
        setCurrentDayUrls(currentDayNews.urls ?? []);
        if (currentDayNews.insufficientSourceContent) setInsufficientSourceContent(true);
      })
      .catch(onFailure)
      .finally(onSettled);

    return () => controller.abort();
  }, [date, category]);

  return (
    <main className={styles["summaries-body"]}>
      <div className={styles["summaries-header"]}>
        <button onClick={() => setDate(date.subtract(1, "day"))}>
          <img src={previousDayBtn} alt="Previous Day" />
        </button>
        <div className={styles["summaries-details"]}>
          <h1 className={styles["category-name"]}>
            {category?.charAt(0).toUpperCase() + category?.slice(1)}
          </h1>
          <h2>{date.format("Do MMMM")}</h2>
          <h2>{date.format("YYYY")}</h2>
        </div>
        <button
          onClick={() => {
            if (date.isSame(dayjs(), "day")) {
              return;
            } else {
              setDate(date.add(1, "day"));
            }
          }}
        >
          <img src={nextDayBtn} alt="Next Day" />
        </button>
      </div>
      <hr className={styles["header-divider"]} />
      {loadError && (
        <p role="alert" className={styles["load-error"]}>
          Some summaries could not be loaded. Please try again.
        </p>
      )}
      {loaded && insufficientSourceContent && (
        <p className={styles["empty-state"]}>
          {summaries.length
            ? "Some articles did not have enough accessible reporting to summarize."
            : "The available articles did not have enough accessible reporting to summarize."}
        </p>
      )}
      {summaries.length > 0 ? (
        summaries.map((summary, i) => (
          <Fragment key={urls[i]}>
            <a
              href={urls[i]}
              className={styles["articles-link"]}
              target="_blank"
              rel="noopener noreferrer"
            >
              <ReactMarkdown allowedElements={["h3", "ul", "li", "p", "strong", "em"]} unwrapDisallowed>
                {summary}
              </ReactMarkdown>
            </a>
            <hr className={styles["articles-divider"]} />
          </Fragment>
        ))
      ) : !loaded && !loadError ? (
        <LoadingSkeleton />
      ) : !loadError && !insufficientSourceContent ? (
        <p className={styles["empty-state"]}>
          No articles available for this day yet. Please check back later.
        </p>
      ) : null}
    </main>
  );
}
