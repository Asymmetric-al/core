import type { ListQuery, Where } from "payload";

function withoutDraftStatus(where: Where): Where {
  const next: Where = {};
  let changed = false;

  for (const [key, value] of Object.entries(where)) {
    if (key === "_status") {
      changed = true;
      continue;
    }

    if ((key !== "and" && key !== "or") || !Array.isArray(value)) {
      next[key] = value;
      continue;
    }

    const remaining = value.map(withoutDraftStatus);

    if (remaining.every((clause, index) => clause === value[index])) {
      next[key] = value;
      continue;
    }

    changed = true;
    const kept = remaining.filter((clause) => Object.keys(clause).length > 0);

    if (kept.length > 0) {
      next[key] = kept;
    }
  }

  return changed ? next : where;
}

function isStatus(field: string) {
  return field === "_status" || field === "-_status";
}

export function pageListQueryCorrection(query: ListQuery): ListQuery | null {
  const patch: ListQuery = {};

  if (query.groupBy && isStatus(query.groupBy)) {
    patch.groupBy = "";
  }

  if (query.sort !== undefined) {
    const sort = Array.isArray(query.sort) ? query.sort : [query.sort];

    const fields = sort
      .flatMap((entry) => entry.split(","))
      .map((field) => field.trim());

    if (fields.some(isStatus)) {
      patch.sort = fields.filter((field) => !isStatus(field)).join(",");
    }
  }

  if (query.where) {
    const where = withoutDraftStatus(query.where);

    if (where !== query.where) {
      patch.where = where;
    }
  }

  return Object.keys(patch).length > 0 ? patch : null;
}
