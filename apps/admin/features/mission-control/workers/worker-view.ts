const REVIEW_VIEWS = ["unreviewed", "alias", "funds"] as const;

export type WorkerView = "all" | (typeof REVIEW_VIEWS)[number];

const SAFETY_VIEWS = new Set<WorkerView>(["alias", "funds"]);

export function workerViewOf(
  review: string | null,
  canChange: boolean,
): WorkerView {
  const asked = REVIEW_VIEWS.find((view) => view === review) ?? "all";

  return SAFETY_VIEWS.has(asked) && !canChange ? "all" : asked;
}

export function workersHref(view: WorkerView, assignmentId?: string) {
  const path =
    assignmentId === undefined
      ? "/workers"
      : `/workers/${encodeURIComponent(assignmentId)}`;

  return view === "all" ? path : `${path}?review=${view}`;
}
