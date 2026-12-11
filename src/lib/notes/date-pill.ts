// Label for the note header's date pill: "Today", "Yesterday", otherwise
// "Mon, Oct 26" (with the year when it isn't this year). Same rule as the
// desktop's DatePillModel.swift.

function startOfDay(date: Date): number {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

export function datePillLabel(date: Date, now: Date = new Date(), locale?: string): string {
  const day = startOfDay(date);
  const today = startOfDay(now);
  if (day === today) return "Today";
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1).getTime();
  if (day === yesterday) return "Yesterday";
  return new Intl.DateTimeFormat(locale, {
    weekday: "short",
    month: "short",
    day: "numeric",
    ...(date.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }),
  }).format(date);
}
