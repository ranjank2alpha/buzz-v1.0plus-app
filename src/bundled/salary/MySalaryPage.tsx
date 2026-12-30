import { useEffect, useState, useSyncExternalStore } from "react";
import { Button } from "../../shared/design-system/ui/Button";
import { MonthSelect, SlipView, Statement } from "./parts";
import styles from "./Salary.module.css";
import type { MySalaryStore } from "./store";

const REFRESH_MS = 60_000;

/** Fork (My Salary, design section 13): one person's own slips. */
export function MySalaryPage({ store }: { store: MySalaryStore }) {
  const { slips, loaded, error } = useSyncExternalStore(
    store.subscribe,
    store.snapshot,
    store.snapshot,
  );
  const [chosen, setChosen] = useState<string>();
  useEffect(() => {
    void store.refresh();
    const timer = setInterval(() => void store.refresh(), REFRESH_MS);
    return () => clearInterval(timer);
  }, [store]);
  const slip = slips.find(({ month }) => month === chosen) ?? slips[0];
  return (
    <section className={styles.page} aria-label="My Salary">
      <div className={`${styles.bar} ${styles.spread}`}>
        <h1 className="text-title">My Salary</h1>
        {slip && (
          <MonthSelect
            label="Month"
            value={slip.month}
            months={slips.map(({ month }) => month)}
            onChange={setChosen}
          />
        )}
      </div>
      {error && (
        <div role="alert" className={styles.bar}>
          <p className={styles.problem}>
            Your salary slips could not be read. {error}
          </p>
          <Button size="sm" onClick={() => void store.refresh()}>
            Try again
          </Button>
        </div>
      )}
      {slip ? (
        <>
          <SlipView slip={slip} />
          <Statement slips={slips} />
        </>
      ) : (
        !error && (
          <p role="status">
            {loaded
              ? "No salary slips yet. A slip appears here once the month's salary is marked as paid."
              : "Reading your salary slips…"}
          </p>
        )
      )}
    </section>
  );
}
