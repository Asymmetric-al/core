"use client";

import { useCrmPartyViews } from "@asym/database/hooks";
import type {
  PartyDefinition,
  PartyScope,
  PartyView,
  PartyViewTableId,
} from "@asym/database/types";
import { useQueryStates } from "nuqs";
import { useEffect, useMemo, useRef } from "react";
import { columnTiers } from "./columns";
import {
  columnsFromOverrides,
  listDelta,
  listParsers,
  listState,
  missingViewAddress,
  overridesFromColumns,
  partyViewAddress,
  readColumnOverrides,
  resolvePartyView,
  sameColumns,
  sameId,
  writeColumnOverrides,
} from "./list-address";
import type { PartyListState, UsablePartyView } from "./list-address";
import { runDetached } from "../_lib/route-guards";

function encodeStateKey(
  chosenId: string,
  shownId: string,
  definition: PartyDefinition,
  search: string,
) {
  return [chosenId, shownId, JSON.stringify(definition), search].join("\0");
}

export function useListViews(scope: PartyScope) {
  const tableId: PartyViewTableId =
    scope === "all" ? "crm.records" : `crm.${scope}`;

  const { query, mutation, readCached } = useCrmPartyViews(tableId);
  const [params, write] = useQueryStates(listParsers, { history: "push" });
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;

    return () => {
      mounted.current = false;
    };
  }, []);

  const { chosen, shown, first, notice, fallback, fromLink } = resolvePartyView(
    query.data,
    params.view,
    params.filter,
  );

  const current = fallback
    ? { ...params, filter: null, sort: null, columns: null }
    : params;

  const state = listState(scope, current, shown?.definition);
  const tiers = useMemo(() => columnTiers(scope), [scope]);
  const widest = tiers[0] ?? {};

  const viewOverrides =
    shown && !shown.isSystem
      ? overridesFromColumns(widest, shown.definition.columns)
      : {};

  const addressOverrides = readColumnOverrides(current.columns);
  const columnOverrides = addressOverrides ?? viewOverrides;
  const columns = columnsFromOverrides(widest, columnOverrides);
  const viewColumns = columnsFromOverrides(widest, viewOverrides);

  const definition: PartyDefinition = {
    version: 1,
    viewType: "table",
    filters: state.filters,
    sort: [state.sort],
    columns,
  };

  const changed =
    !!shown &&
    (!sameColumns(columns, viewColumns) ||
      JSON.stringify(state.filters) !==
        JSON.stringify(shown.definition.filters) ||
      state.sort.field !== shown.definition.sort[0].field ||
      state.sort.dir !== shown.definition.sort[0].dir);

  const stateKey = encodeStateKey(
    chosen?.id ?? "",
    shown?.id ?? "",
    definition,
    state.search,
  );

  useEffect(() => {
    if (!chosen?.definition || notice) {
      return;
    }

    const patch = missingViewAddress(chosen, params, state);

    if (patch) {
      runDetached(write(patch, { history: "replace" }));
    }
  }, [chosen, notice, params, state, write]);

  function openView(id: string) {
    if (!mounted.current) {
      return;
    }

    runDetached(write({ view: id }));
  }

  function select(view: PartyView, search = state.search) {
    if (!mounted.current) {
      return;
    }

    if (
      chosen &&
      sameId(chosen.id, view.id) &&
      !changed &&
      !notice &&
      !params.after &&
      params.columns === null
    ) {
      return;
    }

    if (view.definition) {
      runDetached(
        write({
          ...partyViewAddress(view, {
            ...state,
            search,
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
    return shown ? partyViewAddress(shown, next) : listDelta(next);
  }

  function updateColumns(nextOverrides: Record<string, boolean>) {
    if (!mounted.current) {
      return;
    }

    const next = {
      columns: writeColumnOverrides(nextOverrides, viewOverrides),
    };

    runDetached(
      write(
        notice && shown ? { ...partyViewAddress(shown, state), ...next } : next,
      ),
    );
  }

  function defaultAfterDelete(): UsablePartyView | undefined {
    const cached = readCached();

    if (!cached) {
      return first;
    }

    const preferred = cached.views.find(
      (view): view is UsablePartyView =>
        sameId(view.id, cached.defaultViewId) && view.definition !== null,
    );

    return (
      preferred ??
      cached.views.find(
        (view): view is UsablePartyView =>
          view.isSystem && view.definition !== null,
      ) ??
      first
    );
  }

  function stateKeyForView(view: UsablePartyView, search: string) {
    const viewCols = view.isSystem
      ? columnsFromOverrides(widest, {})
      : columnsFromOverrides(
          widest,
          overridesFromColumns(widest, view.definition.columns),
        );

    return encodeStateKey(
      view.id,
      view.id,
      {
        version: 1,
        viewType: "table",
        filters: view.definition.filters,
        sort: [view.definition.sort[0]],
        columns: viewCols,
      },
      search,
    );
  }

  return {
    query,
    mutation,
    readCached,
    state,
    changed,
    definition,
    stateKey,
    stateKeyForView,
    notice,
    fromLink,
    chosen,
    shown,
    first,
    tiers,
    columnOverrides,
    openView,
    select,
    write,
    delta,
    updateColumns,
    defaultAfterDelete,
  };
}

export type ListViewsState = ReturnType<typeof useListViews>;
