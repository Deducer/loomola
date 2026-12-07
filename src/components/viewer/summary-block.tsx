export function SummaryBlock({
  summary,
  placeholder = null,
}: {
  summary: string | null | undefined;
  placeholder?: string | null;
}) {
  if (!summary && !placeholder) return null;
  return (
    <section className="mt-8">
      <div className="rounded-xl border border-border bg-bg-subtle/60 p-5 sm:p-6">
        <div className="mb-2.5 text-xs font-semibold uppercase tracking-wider text-text-muted">
          Summary
        </div>
        <p
          className={
            summary
              ? "max-w-[75ch] text-[15px] leading-[1.65] text-text"
              : "text-[15px] leading-[1.65] text-text-muted"
          }
        >
          {summary || placeholder}
        </p>
      </div>
    </section>
  );
}
