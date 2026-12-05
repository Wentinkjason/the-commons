// What: formatWhen, the one way the web formats a time it was given (an ISO string from the API, a number, a Date)
// with an Intl.DateTimeFormat: an invalid time gives the fallback (empty by default) instead of throwing.
// Why: outside review 2026-12-02, M24. Intl.DateTimeFormat.prototype.format throws RangeError on an invalid Date, and
// these calls sit in render (the chat's message times, a message's history, agent activity, the dice line, an agent's
// card), so one bad timestamp from the API, or a missing one, blanked the page. The error boundary
// (home/ErrorBoundary.tsx) now catches what is left; this keeps a bad time from getting that far.
// How to tell it works: components/when.test.ts (and notification-state's relativeTime on a bad time).
// What makes it stale: Intl.DateTimeFormat.format no longer throwing on invalid dates (then this is only a fallback).

export function formatWhen(
  fmt: Pick<Intl.DateTimeFormat, "format">,
  value: string | number | Date | null | undefined,
  fallback = "",
): string {
  if (value === null || value === undefined || value === "") return fallback;
  const d = value instanceof Date ? value : new Date(value);
  return Number.isFinite(d.getTime()) ? fmt.format(d) : fallback;
}
