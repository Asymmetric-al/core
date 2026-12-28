"use client";

import { documentStorageKey } from "@asym/database/document-storage";
import { useCrmPartyViews } from "@asym/database/hooks";
import { partyDefinitionSchema } from "@asym/database/types";
import type {
  PartyDefinition,
  PartyScope,
  PartyView,
  PartyViewsResponse,
  PartyViewTableId,
} from "@asym/database/types";
import { useQueryStates } from "nuqs";
import { useEffect } from "react";
import { z } from "zod";
import { columnTiers } from "./columns";
import { listParsers, listDelta, listState } from "./list-address";
import type { PartyListState } from "./list-address";
import { runDetached } from "../_lib/route-guards";

type Columns = PartyDefinition["columns"];

const fields = partyDefinitionSchema.shape.columns.element.options;

export function visibleColumns(visibility: Record<string, boolean>) {
  return fields.filter(
    (field) => field === "name" || visibility[field] !== false,
  );
}

function sameColumns(a: Columns, b: Columns) {
  return a.length === b.length && a.every((id) => b.includes(id));
}

function visitedView(id: string, remember = false) {
  const key = documentStorageKey(`crm.view.${id}`);

  try {
    if (key && remember) {
      sessionStorage.setItem(key, "open");

      return true;
    }

    return key !== null && sessionStorage.getItem(key) === "open";
  } catch {
    return false;
  }
}

function resolveView(
  data: PartyViewsResponse | undefined,
  requested: string | null,
  hasFilters: boolean,
) {
  const first = data?.views.find(
    (view) => view.isSystem && view.definition !== null,
  );

  const id = z.guid().safeParse(requested).data;

  const choice = data?.views.find(
    (view) => view.id === (id ?? data.defaultViewId),
  );

  if (!data || !first) {
    return { active: undefined, first, notice: "", fallback: false };
  }

  if (choice?.definition) {
    return { active: choice, first, notice: "", fallback: false };
  }

  if (!choice && id && hasFilters && !visitedView(id)) {
    return {
      active: first,
      first,
      notice:
        "This view is private or was deleted. Showing the filters from the link.",
      fallback: false,
    };
  }

  const reason =
    choice?.error ?? "This view was deleted or is no longer available";

  return {
    active: first,
    first,
    notice: `${reason}. Showing ${first.name}.`,
    fallback: true,
  };
}

function address(view: PartyView, state: PartyListState) {
  const { sort, filters } = state;
  const standard = view.definition?.sort[0];
  const delta = listDelta(state);
  const filter = JSON.stringify(filters);

  return {
    ...delta,
    view: view.id,
    filter:
      view.isSystem && filter === JSON.stringify(view.definition?.filters)
        ? null
        : filter,
    sort:
      view.isSystem &&
      sort.field === standard?.field &&
      sort.dir === standard.dir
        ? null
        : `${sort.field}:${sort.dir}`,
  };
}

export function useListViews(scope: PartyScope) {
  const tableId: PartyViewTableId =
    scope === "all" ? "crm.records" : `crm.${scope}`;

  const { query, mutation } = useCrmPartyViews(tableId);
  const [params, write] = useQueryStates(listParsers, { history: "push" });

  const { active, first, notice, fallback } = resolveView(
    query.data,
    params.view,
    !!params.filter,
  );

  const defaults = active?.definition ?? undefined;

  const current = fallback
    ? { ...params, filter: null, sort: null, after: null, columns: null }
    : params;

  const state = listState(scope, current, defaults);
  const tiers = columnTiers(scope);

  const standard =
    active?.isSystem === false && defaults
      ? defaults.columns
      : visibleColumns(tiers[0] ?? {});

  const selected = partyDefinitionSchema.shape.columns.safeParse(
    current.columns?.split(","),
  ).data;

  const columns = selected ?? standard;
  const fixed = selected !== undefined || active?.isSystem === false;

  const visibility = Object.fromEntries(
    fields
      .filter((field) => field !== "name" && !columns.includes(field))
      .map((field) => [field, false]),
  );

  const definition: PartyDefinition = {
    version: 1,
    viewType: "table",
    filters: state.filters,
    sort: [state.sort],
    columns,
  };

  const changed =
    !!defaults &&
    (!sameColumns(columns, standard) ||
      JSON.stringify(state.filters) !== JSON.stringify(defaults.filters) ||
      state.sort.field !== defaults.sort[0].field ||
      state.sort.dir !== defaults.sort[0].dir);

  useEffect(() => {
    if (!active || active.isSystem) {
      return;
    }

    visitedView(active.id, true);
  }, [active]);

  useEffect(() => {
    if (
      active &&
      !notice &&
      (!params.view || (!active.isSystem && (!params.filter || !params.sort)))
    ) {
      runDetached(write(address(active, state), { history: "replace" }));
    }
  }, [active, notice, params.view, params.filter, params.sort, state, write]);

  function select(view: PartyView) {
    if (view.definition) {
      runDetached(
        write({
          ...address(view, {
            ...state,
            after: null,
            filters: view.definition.filters,
            sort: view.definition.sort[0],
          }),
          columns: null,
        }),
      );
    } else {
      runDetached(
        write({
          view: view.id,
          columns: null,
          after: null,
          filter: null,
          sort: null,
        }),
      );
    }
  }

  function delta(next: PartyListState) {
    return active ? address(active, next) : listDelta(next);
  }

  function updateColumns(next: Record<string, boolean>) {
    const visible = visibleColumns(next);

    const change = {
      columns: sameColumns(visible, standard) ? null : visible.join(","),
    };

    runDetached(
      write(
        notice && active ? { ...address(active, state), ...change } : change,
      ),
    );
  }

  return {
    query,
    mutation,
    state,
    changed,
    definition,
    notice,
    active,
    first,
    select,
    write,
    delta,
    tiers: fixed ? [visibility] : tiers,
    updateColumns,
  };
}

export type ListViewsState = ReturnType<typeof useListViews>;
