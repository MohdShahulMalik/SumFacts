import { faLock } from "@fortawesome/free-solid-svg-icons";
import { FontAwesomeIcon } from "@fortawesome/react-fontawesome";
import styles from "../styles/loading.module.scss";

export default function Loading() {
  return (
    <div className={styles.loading} role="status">
      <span className={styles.indicator} aria-hidden="true">
        <FontAwesomeIcon icon={faLock} />
      </span>
      Checking your session…
    </div>
  );
}
