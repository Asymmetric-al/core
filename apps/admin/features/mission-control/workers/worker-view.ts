export type WorkerView = "all" | "unreviewed" | "alias";

export function workerViewOf(review: string | null): WorkerView {
  return review === "unreviewed" || review === "alias" ? review : "all";
}

export function workersHref(view: WorkerView, assignmentId?: string) {
  const path =
    assignmentId === undefined
      ? "/workers"
      : `/workers/${encodeURIComponent(assignmentId)}`;

  return view === "all" ? path : `${path}?review=${view}`;
}
