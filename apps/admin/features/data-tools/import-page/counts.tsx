import {
  MetricCard,
  MetricGrid,
} from "@asym/ui/components/primitives/metric-card";

export function Counts({
  label,
  counts,
}: {
  label: string;
  counts: readonly (readonly [
    name: string,
    count: number,
    tone?: "attention",
  ])[];
}) {
  return (
    <MetricGrid label={label}>
      {counts.map(([name, count, tone]) => (
        <MetricCard
          key={name}
          label={name}
          value={count.toLocaleString("en-US")}
          tone={count > 0 ? tone : undefined}
          compactOnPhone
        />
      ))}
    </MetricGrid>
  );
}
