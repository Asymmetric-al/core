export function Counts({
  label,
  counts,
}: {
  label: string;
  counts: readonly (readonly [string, number])[];
}) {
  return (
    <section aria-label={label}>
      <dl className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        {counts.map(([name, count]) => (
          <div key={name} className="rounded-lg border p-4">
            <dt className="text-sm text-muted-foreground">{name}</dt>
            <dd className="text-2xl font-semibold tabular-nums">
              {count.toLocaleString("en-US")}
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
