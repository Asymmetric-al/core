const REVIEW_VIEWS = ["unreviewed", "alias", "funds"] as const;

export type WorkerView = "all" | (typeof REVIEW_VIEWS)[number];

export function workerViewOf(review: string | null): WorkerView {
  return REVIEW_VIEWS.find((view) => view === review) ?? "all";
}

export function workersHref(view: WorkerView, assignmentId?: string) {
  const path =
    assignmentId === undefined
      ? "/workers"
      : `/workers/${encodeURIComponent(assignmentId)}`;

  return view === "all" ? path : `${path}?review=${view}`;
}
