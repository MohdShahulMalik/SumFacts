import twoMen from "../assets/two-men.webp";
import styles from "../styles/about.module.scss";
import { useAuth0 } from "@auth0/auth0-react";

export default function About() {
  const { loginWithRedirect } = useAuth0();

  return (
    <main className={styles["about-body"]}>
      <div className={styles["app-description"]}>
        <h1 className={styles["tag"]}>About SumFacts</h1>
        <h3 className={styles["extended-description"]}>
          SumFacts is a free news summarizer and fact-checker. We give you
          short summaries of the top stories from trusted sources, and we
          check the claims you hear online.
        </h3>
      </div>

      <div className={styles["globe-img"]} role="img" aria-label="Globe"></div>

      <hr className={styles["divider"]} />

      <h2 className={styles["section-heading"]}>Our Mission</h2>
      <p className={styles["mission-paragraph"]}>
        Misinformation spreads fast, especially on social media. SumFacts
        exists so you don&apos;t have to take anyone&apos;s word for it, ours
        included. We summarize the day&apos;s most important stories from
        trusted sources, and we fact-check the claims going around. Every
        verdict comes with the sources behind it, so you can read them and
        decide for yourself.
      </p>

      <div className={styles["ai-note"]}>
        <h2>How Our Fact-Checks Work</h2>
        <p>
          SumFacts retrieves public sources and asks Google&apos;s Gemini AI
          to compare your claim with the evidence. When the evidence is
          insufficient, we say so. AI can make mistakes, so please check the
          references before sharing a claim.
        </p>
      </div>

      <hr className={styles["divider"]} />

      <div className={styles["visual-description"]}>
        <span className={styles["visual-description-text"]}>
          Let&apos;s stay informed today!
        </span>
        <img
          className={styles["two-men-img"]}
          src={twoMen}
          alt="two men discussing news"
        />
      </div>

      <div className={styles["get-started-container"]}>
        <h2 className={styles["get-started-heading"]}>
          Get started with SumFacts today
        </h2>
        <p className={styles["get-started-paragraph"]}>
          Free and open to everyone. Start with today&apos;s top stories, or
          paste a claim and see what holds up.
        </p>
        <button
          className={styles["sign-up-btn"]}
          onClick={() => loginWithRedirect()}
        >
          Get Started
        </button>
      </div>
    </main>
  );
}
