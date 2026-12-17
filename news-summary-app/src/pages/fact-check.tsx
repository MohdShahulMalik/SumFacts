import { useState, useEffect, useRef } from "react";
import ReactMarkdown from "react-markdown";
import styles from "../styles/fact-check.module.scss";

type FactCheckResult = {
  assessment: string;
  references: string[];
  referenceTitles: string[];
};

async function fetchFactCheck(claim: string, signal: AbortSignal): Promise<FactCheckResult> {
  const response = await fetch("/fact-check", {
    method: "POST",
    signal,
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ claim }),
  });

  if (!response.ok) {
    throw new Error(`Fact-check request failed (${response.status})`);
  }

  const data: FactCheckResult = await response.json();
  if (!data.assessment?.trim()) throw new Error("Missing assessment");
  return data;
}

export default function FactCheck() {
  const [input, setInput] = useState<string>("");
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<FactCheckResult | null>(null);
  const [error, setError] = useState(false);
  const pending = useRef<AbortController | null>(null);

  useEffect(() => () => pending.current?.abort(), []);

  const submit = async () => {
    const claim = input.trim();
    if (!claim || pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    setLoading(true);
    setError(false);
    setResult(null);
    try {
      setResult(await fetchFactCheck(claim, controller.signal));
    } catch {
      if (!controller.signal.aborted) setError(true);
    } finally {
      pending.current = null;
      setLoading(false);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void submit();
    }
  };

  return (
    <div className={styles["fact-check-body"]}>
      {!result && !loading ? (
        <div>
          <h1>Fact Check</h1>
          <h3>Reveal The Truth Behind Everything*</h3>
        </div>
      ) : (
        <div className={styles["empty-heading"]}></div>
      )}
      <textarea
        value={input}
        readOnly={loading}
        onChange={(e) => {
          setInput(e.target.value);
          setResult(null);
          setError(false);
        }}
        onKeyDown={handleKeyDown}
        placeholder="Enter a claim or a news story"
        className={styles["input"]}
      />
      {result ? (
        <div className={styles["result-container"]}>
          <div className={styles["result"]}>
            <ReactMarkdown disallowedElements={["img", "a"]} unwrapDisallowed>
              {result.assessment}
            </ReactMarkdown>
          </div>
          <p className={styles["ai-warning"]}>
            AI assessments can be wrong. Check the evidence before acting on a claim.
          </p>
          {result.references.length > 0 && (
            <details className={styles["references"]}>
              <summary className={styles["references-summary"]}>
                References
              </summary>
              <ol>
                {result.references.map((ref, i) => (
                  <li key={ref}>
                    <a href={ref} className={styles["reference-link"]}>
                      {result.referenceTitles[i] || ref}
                    </a>
                  </li>
                ))}
              </ol>
            </details>
          )}
        </div>
      ) : loading ? (
        <div role="status" className={styles["loading-result"]}>Fact Checking...</div>
      ) : (
        <div className={styles["empty-result"]}></div>
      )}

      {error && (
        <p role="alert" className={styles["error-message"]}>
          Something went wrong while fact-checking. Please try again.
        </p>
      )}
      <button className={styles["submit-btn"]} disabled={loading || !input.trim()} onClick={submit}>
        Check
      </button>
    </div>
  );
}
