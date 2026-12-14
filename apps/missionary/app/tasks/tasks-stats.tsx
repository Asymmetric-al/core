import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import { cn } from "@asym/ui/lib/utils";

type TasksStats = {
  notStarted: number;
  inProgress: number;
  completed: number;
  overdue: number;
  dueToday: number;
};

export type TasksSummary = TasksStats | "loading" | "unavailable";

function isTasksStats(summary: TasksSummary): summary is TasksStats {
  return typeof summary !== "string";
}

export function TasksStatsGrid({ summary }: { summary: TasksSummary }) {
  const loading = summary === "loading";
  const stats = isTasksStats(summary) ? summary : undefined;

  const figures = [
    { label: "Open", value: stats && stats.notStarted + stats.inProgress },
    { label: "Done", value: stats?.completed },
    {
      label: "Overdue",
      value: stats?.overdue,
      urgent:
        stats !== undefined &&
        stats.overdue !== 0 &&
        !Number.isNaN(stats.overdue),
    },
    { label: "Due today", value: stats?.dueToday },
  ];

  return (
    <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4" aria-busy={loading}>
      {figures.map(({ label, value, urgent }) => (
        <div
          key={label}
          className="flex min-w-0 flex-col gap-1 rounded-xl border border-border bg-card px-4 py-3 sm:py-4"
        >
          <dt className="text-sm text-muted-foreground">{label}</dt>
          <dd
            className={cn(
              "text-2xl font-semibold tabular-nums tracking-tight",
              urgent ? "text-destructive" : "text-foreground",
            )}
          >
            {loading ? (
              <Skeleton className="h-lh w-8" />
            ) : (
              (value ?? (
                <>
                  <span aria-hidden="true">—</span>
                  <span className="sr-only">Not available</span>
                </>
              ))
            )}
          </dd>
        </div>
      ))}
    </dl>
  );
}
