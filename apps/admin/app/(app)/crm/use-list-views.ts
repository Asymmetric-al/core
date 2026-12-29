"use client";

import { useCrmPartyViews } from "@asym/database/hooks";
import type {
  PartyDefinition,
  PartyFilter,
  PartyScope,
  PartySort,
  PartyView,
  PartyViewTableId,
} from "@asym/database/types";
import { useQueryStates } from "nuqs";
import { useEffect, useMemo, useRef, useState } from "react";
import { z } from "zod";
import { columnTiers, sortColumn } from "./columns";
import {
  columnsFromOverrides,
  listDelta,
  listParsers,
  listState,
  outdatedPrivateCopy,
  overridesFromColumns,
  partyViewAddress,
  readColumnOverrides,
  resolvePartyView,
  sameColumnOverrides,
  sameId,
  viewsLoadErrorMessage,
  writeColumnOverrides,
} from "./list-address";
import type { PartyListState, UsablePartyView } from "./list-address";
import { runDetached } from "../_lib/route-guards";
import { useLatestCallback } from "../_lib/use-latest-callback";

const searchEntry = z.object({ crmPendingSearch: z.string() });

function filteredColumns(filter: PartyFilter): string[] {
  if ("field" in filter) {
    return [filter.field];
  }

  return ("and" in filter ? filter.and : filter.or).flatMap(filteredColumns);
}

function automaticColumns(sort: PartySort, filters: PartyFilter) {
  return [sortColumn(sort.field), ...filteredColumns(filters)];
}

function matchesAddress(params: Record<string, string | null>) {
  const current = new URLSearchParams(window.location.search);

  return Object.entries(params).every(
    ([key, value]) =>
      current.get(key) === value && current.getAll(key).length <= 1,
  );
}

function correctAddress(patch: Record<string, string | null>) {
  const url = new URL(window.location.href);

  for (const [key, value] of Object.entries(patch)) {
    if (value === null) {
      url.searchParams.delete(key);
    } else {
      url.searchParams.set(key, value);
    }
  }

  window.history.replaceState(window.history.state, "", url);
}

export function useListViews(scope: PartyScope, onResetWindow?: () => void) {
  const tableId: PartyViewTableId =
    scope === "all" ? "crm.records" : `crm.${scope}`;

  const { query, mutation, readCached } = useCrmPartyViews(tableId);
  const [raw, update] = useQueryStates(listParsers, { history: "push" });

  const [linkId, setLinkId] = useState(raw.edited === "1" ? raw.view : null);

  if (linkId && !sameId(raw.view, linkId)) {
    setLinkId(null);
  }

  const [correction, setCorrection] = useState<{
    source: typeof raw;
    patch: Partial<typeof raw>;
  } | null>(null);

  const pending = correction?.source === raw ? correction.patch : null;

  const params = useMemo(
    () => (pending ? { ...raw, ...pending } : raw),
    [pending, raw],
  );

  const correct = useLatestCallback((patch: Partial<typeof raw>) => {
    if (!matchesAddress(params)) {
      return;
    }

    correctAddress(patch);
    setCorrection({ source: raw, patch: { ...pending, ...patch } });
  });

  const [pendingSearch, setPendingSearch] = useState<string | null>(null);

  function write(
    next: Partial<typeof raw>,
    options?: Parameters<typeof update>[1],
  ) {
    if (linkId && ("view" in next || "filter" in next || "columns" in next)) {
      setLinkId(null);
    }

    if (
      pendingSearch &&
      options?.history !== "replace" &&
      matchesAddress(params)
    ) {
      window.history.replaceState(
        { ...window.history.state, crmPendingSearch: pendingSearch },
        "",
      );
    }

    return update({ ...pending, ...next }, options);
  }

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
    params.sort,
    params.columns,
  );

  const [picks, setPicks] = useState<{
    address: Pick<typeof raw, "view" | "columns" | "filter" | "sort">;
    original: Pick<typeof raw, "filter" | "sort"> | null;
  } | null>(null);

  const pendingPicks =
    picks &&
    !pending &&
    picks.address.view === params.view &&
    picks.address.columns === params.columns
      ? picks
      : null;

  const original =
    pendingPicks?.address.filter === params.filter &&
    pendingPicks.address.sort === params.sort
      ? pendingPicks.original
      : null;

  const mergePicks = Boolean(
    pendingPicks && chosen?.definition && params.edited === "1",
  );

  if (
    picks &&
    (picks.address.view !== params.view || (query.data && !mergePicks))
  ) {
    setPicks(null);
  }

  const linked = z.guid().safeParse(params.view).success;

  const ignoreCopy = Boolean(
    chosen?.definition && !chosen.isSystem && linked && params.edited !== "1",
  );

  const current =
    fallback || ignoreCopy || (mergePicks && original)
      ? {
          ...params,
          filter: chosen?.isSystem ? (original?.filter ?? null) : null,
          sort: chosen?.isSystem ? (original?.sort ?? null) : null,
          columns: null,
          after: fallback ? null : params.after,
        }
      : params;

  const state = listState(scope, current, shown?.definition);
  const tiers = useMemo(() => columnTiers(scope), [scope]);
  const widest = tiers[0] ?? {};

  const viewOverrides =
    shown && !shown.isSystem
      ? overridesFromColumns(
          widest,
          shown.definition.columns,
          shown.definition.keepVisible,
          automaticColumns(shown.definition.sort[0], shown.definition.filters),
        )
      : {};

  const columnOverrides = mergePicks
    ? { ...viewOverrides, ...readColumnOverrides(params.columns) }
    : (readColumnOverrides(current.columns) ?? viewOverrides);

  const automatic = automaticColumns(state.sort, state.filters);
  const columns = columnsFromOverrides(widest, columnOverrides, automatic);

  const keepVisible = columns.filter(
    (id) =>
      columnOverrides[id] && (widest[id] !== false || automatic.includes(id)),
  );

  const definition: PartyDefinition = {
    version: 1,
    viewType: "table",
    filters: state.filters,
    sort: [state.sort],
    columns,
  };

  if (keepVisible.length) {
    definition.keepVisible = keepVisible;
  }

  function isEdited(
    filters: PartyDefinition["filters"],
    sort: PartyDefinition["sort"][0],
    overrides: Record<string, boolean>,
  ) {
    return (
      !!shown &&
      (!sameColumnOverrides(overrides, viewOverrides) ||
        JSON.stringify(filters) !== JSON.stringify(shown.definition.filters) ||
        sort.field !== shown.definition.sort[0].field ||
        sort.dir !== shown.definition.sort[0].dir)
    );
  }

  const changed = isEdited(state.filters, state.sort, columnOverrides);
  const loadError = viewsLoadErrorMessage(params.view, params.filter);

  const resolvedColumns = mergePicks
    ? writeColumnOverrides(columnOverrides, viewOverrides)
    : null;

  useEffect(() => {
    if (!mergePicks || !shown || !matchesAddress(params)) {
      return;
    }

    const { filter, sort } = partyViewAddress(shown, state);
    const edited = changed && !shown.isSystem ? "1" : null;

    if (
      filter !== params.filter ||
      sort !== params.sort ||
      resolvedColumns !== params.columns ||
      edited !== params.edited
    ) {
      runDetached(
        update(
          { filter, sort, columns: resolvedColumns, edited },
          { history: "replace" },
        ),
      );
    }
  }, [shown, mergePicks, update, changed, state, params, resolvedColumns]);

  const stateKey = [
    chosen?.id ?? "",
    shown?.id ?? "",
    JSON.stringify(definition),
    state.search,
  ].join("\0");

  useEffect(() => {
    const patch =
      chosen?.definition && !notice
        ? outdatedPrivateCopy(chosen, params)
        : null;

    if (patch) {
      correct(patch);
    }
  }, [chosen, notice, params, correct]);

  function openView(view: UsablePartyView) {
    if (
      mounted.current &&
      (matchesAddress(params) || (pending && matchesAddress(raw)))
    ) {
      runDetached(
        write({
          ...partyViewAddress(view, {
            ...state,
            filters: view.definition.filters,
            sort: view.definition.sort[0],
          }),
          columns: null,
          edited: null,
        }),
      );
    }
  }

  function clearEdited() {
    if (mounted.current && (params.edited === "1" || params.columns !== null)) {
      setLinkId(null);
      correct({ edited: null, columns: null });
    }
  }

  function select(view: PartyView, search = state.search) {
    if (
      !mounted.current ||
      (chosen &&
        sameId(chosen.id, view.id) &&
        !changed &&
        !notice &&
        !params.after &&
        params.columns === null &&
        params.edited === null)
    ) {
      return;
    }

    onResetWindow?.();

    runDetached(
      write(
        view.definition
          ? {
              ...partyViewAddress(view, {
                ...state,
                search,
                after: null,
                filters: view.definition.filters,
                sort: view.definition.sort[0],
              }),
              columns: null,
              edited: null,
            }
          : {
              view: view.id,
              columns: null,
              edited: null,
              after: null,
              filter: null,
              sort: null,
            },
      ),
    );
  }

  const pendingLink = !shown && linked;

  function delta(next: PartyListState) {
    if (pendingLink) {
      return {
        ...listDelta(next),
        filter: JSON.stringify(next.filters),
        sort: `${next.sort.field}:${next.sort.dir}`,
        edited: "1",
      };
    }

    if (!shown) {
      return { ...listDelta(next), edited: null };
    }

    const nextEdited =
      !shown.isSystem && isEdited(next.filters, next.sort, columnOverrides);

    return {
      ...partyViewAddress(shown, next),
      edited: nextEdited ? "1" : null,
    };
  }

  if (pendingSearch && (linked || params.q !== pendingSearch)) {
    setPendingSearch(null);
  }

  useEffect(() => {
    if (!shown || linked || !params.q) {
      return;
    }

    const search =
      pendingSearch ??
      searchEntry.safeParse(window.history.state).data?.crmPendingSearch;

    if (search === params.q && matchesAddress(params)) {
      runDetached(
        update(
          { ...partyViewAddress(shown, state), edited: null },
          { history: "replace" },
        ),
      );
    }
  }, [pendingSearch, linked, shown, params, state, update]);

  async function updateSearch(value: string) {
    const q = value.trim() || null;

    const address =
      shown && (!linked || fallback)
        ? delta({ ...state, search: value, after: null })
        : { q, email: null, after: null };

    await write(address, { history: "replace" });

    if (mounted.current && !shown && !linked) {
      setPendingSearch(q);
    }
  }

  function updateColumns(selectionByWidth: Record<string, boolean>) {
    if (!mounted.current) {
      return;
    }

    const nextOverrides = { ...selectionByWidth };

    for (const [id, visible] of Object.entries(viewOverrides)) {
      if (nextOverrides[id] === undefined && columnOverrides[id] === !visible) {
        nextOverrides[id] = visible;
      }
    }

    const selection = writeColumnOverrides(nextOverrides, viewOverrides);

    if (pendingLink) {
      const address = delta(state);

      if (params.columns === null || pendingPicks) {
        setPicks({
          address: { ...address, view: params.view, columns: selection },
          original:
            params.edited === "1"
              ? original
              : { filter: params.filter, sort: params.sort },
        });
      }

      runDetached(write({ ...address, columns: selection }));

      return;
    }

    const next = {
      columns: selection,
      edited:
        shown &&
        !shown.isSystem &&
        isEdited(state.filters, state.sort, nextOverrides)
          ? "1"
          : null,
    };

    const anchor =
      shown && (notice || !linked) ? partyViewAddress(shown, state) : null;

    runDetached(write(anchor ? { ...anchor, ...next } : next));
  }

  function defaultAfterDelete(): UsablePartyView | undefined {
    const views = readCached()?.views;
    const defaultId = readCached()?.defaultViewId;

    return (
      views?.find(
        (view): view is UsablePartyView =>
          sameId(view.id, defaultId) && view.definition !== null,
      ) ??
      views?.find(
        (view): view is UsablePartyView =>
          view.isSystem && view.definition !== null,
      ) ??
      first
    );
  }

  return {
    query,
    mutation,
    readCached,
    state,
    changed,
    linkEdits: changed && sameId(chosen?.id, linkId),
    definition,
    stateKey,
    notice,
    fallback,
    fromLink,
    loadError,
    chosen,
    shown,
    first,
    tiers,
    automaticColumns: automatic,
    columnOverrides,
    openView,
    clearEdited,
    select,
    updateSearch,
    write,
    delta,
    updateColumns,
    defaultAfterDelete,
  };
}

export type ListViewsState = ReturnType<typeof useListViews>;
