import dayjs, { Dayjs } from "dayjs";
import "../config/app-config.js";

export function newsDay(day: Dayjs): string {
  return day.utc().format("YYYY-MM-DD");
}

export function newsWindow(day: Dayjs, now = dayjs()) {
  // The API/client use ISO dates. Keep the existing UTC calendar day explicit,
  // independent of the deployment's timezone. Do not widen an empty day.
  const start = day.utc().startOf("day");
  return {
    from: start.toISOString(),
    to: new Date(Math.min(start.add(1, "day").valueOf() - 1, now.valueOf())).toISOString(),
  };
}
