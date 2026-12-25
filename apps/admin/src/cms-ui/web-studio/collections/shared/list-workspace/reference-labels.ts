"use client";

import { ownApiFetch } from "@asym/database/own-api";
import { useEffect, useMemo, useState } from "react";

import { runDetached } from "../../../../../../lib/detached";
import { isString } from "../../../../../../lib/value-guards";
import { fetchStudioFunds } from "../../../flows/studio-funds";
import { fetchStudioMissionaries } from "../../../flows/studio-missionaries";

import type { JsonBodyObject } from "../../../../../../lib/value-guards";
import type { RelationshipFilterOptions } from "./payload-where-filters";
import type { FilterOption } from "@asym/ui/components/shadcn/data-table";

type ReferenceAccessor = "missionaryId" | "fundId";

type DirectoryFetcher = (path: string, init?: RequestInit) => Promise<Response>;

export type ReferenceLabels = {
  labels: RelationshipFilterOptions;
  unavailable: readonly string[];
};

const NO_REFERENCE_LABELS: ReferenceLabels = { labels: {}, unavailable: [] };

type ReferenceSource = {
  /** What the cells name: the column's heading once names show. */
  title: string;
  load: (
    fetcher: DirectoryFetcher,
    signal?: AbortSignal,
  ) => Promise<FilterOption[]>;
};

const REFERENCE_ACCESSORS: readonly ReferenceAccessor[] = [
  "missionaryId",
  "fundId",
];

/**
 * Text fields that hold an Asym record's id (Giving Pages' missionary,
 * Project Pages' fund), with the admin list that names those records: the
 * same lists, and the same names, the create flows choose from.
 */
const REFERENCE_SOURCES = {
  missionaryId: {
    title: "Missionary",
    load: async (fetcher, signal) =>
      (await fetchStudioMissionaries(signal, fetcher)).flatMap((row) => {
        const label =
          row.profile?.full_name?.trim() ||
          row.profile?.display_name?.trim() ||
          "";

        return label ? [{ value: row.id, label }] : [];
      }),
  },
  fundId: {
    title: "Fund",
    load: async (fetcher, signal) =>
      (await fetchStudioFunds(signal, fetcher)).flatMap((row) => {
        const label = row.name?.trim() ?? "";

        return label ? [{ value: row.id, label }] : [];
      }),
  },
} satisfies Record<ReferenceAccessor, ReferenceSource>;

/** The source behind a reference-ID column (own keys only). */
function referenceSource(accessor: string): ReferenceSource | undefined {
  if (accessor === "missionaryId") {
    return REFERENCE_SOURCES.missionaryId;
  }

  if (accessor === "fundId") {
    return REFERENCE_SOURCES.fundId;
  }

  return undefined;
}

/** Whether `accessor` is a reference-ID column the list can name. */
export function isReferenceColumn(accessor: string): boolean {
  return referenceSource(accessor) !== undefined;
}

export function isNamedReferenceColumn(
  accessor: string,
  labels: RelationshipFilterOptions | undefined,
): boolean {
  return isReferenceColumn(accessor) && (labels?.[accessor]?.length ?? 0) > 0;
}

/**
 * A named reference-ID column's heading: the record its cells name
 * ("Missionary", "Fund"), not the stored field's label ("Missionary ID").
 * Null for other columns. The copy button keeps the field's label, since it
 * copies the ID.
 */
export function referenceColumnTitle(
  accessor: string,
  labels: RelationshipFilterOptions | undefined,
): string | null {
  return isNamedReferenceColumn(accessor, labels)
    ? (referenceSource(accessor)?.title ?? null)
    : null;
}

export function unavailableNamesNotice(
  accessors: readonly string[],
): string | null {
  const [first, ...rest] = REFERENCE_ACCESSORS.flatMap((accessor) =>
    accessors.includes(accessor) ? [REFERENCE_SOURCES[accessor].title] : [],
  );

  if (!first) {
    return null;
  }

  const names = [first, ...rest.map((title) => title.toLowerCase())].join(
    " and ",
  );

  return `${names} names didn't load, so this list shows IDs. Reload the page to try again.`;
}

/**
 * The Asym record a document references (a giving page's missionary, a
 * project page's fund): its field, stored ID and the label that ID goes by
 * ("Missionary ID"). Null when the document holds none.
 */
export function documentReferenceOf(
  data: JsonBodyObject | null | undefined,
): { accessor: string; id: string; idLabel: string } | null {
  for (const accessor of REFERENCE_ACCESSORS) {
    const value = data?.[accessor];

    if (isString(value) && value.trim()) {
      return {
        accessor,
        id: value,
        idLabel: `${REFERENCE_SOURCES[accessor].title} ID`,
      };
    }
  }

  return null;
}

/**
 * Names for the reference-ID columns among `accessors`, keyed by accessor.
 * A list that fails to load (or that the viewer may not read) names nothing,
 * and its cells keep the short ID.
 *
 * The lists are Mission Control's own API, which the Web Studio cookie never
 * reaches, so they are read through the own-API wrapper with the tenant and
 * assignment of the document's scope (plan 5.2; WP2b, AL-2675).
 */
export async function loadReferenceLabels({
  accessors,
  fetcher = ownApiFetch,
  signal,
}: {
  accessors: readonly string[];
  fetcher?: DirectoryFetcher;
  signal?: AbortSignal;
}): Promise<ReferenceLabels> {
  const entries = await Promise.all(
    accessors.flatMap((accessor) => {
      const source = referenceSource(accessor);

      if (!source) {
        return [];
      }

      return [
        (async (): Promise<
          readonly [string, readonly FilterOption[] | null]
        > => {
          try {
            return [accessor, await source.load(fetcher, signal)];
          } catch {
            return [accessor, null];
          }
        })(),
      ];
    }),
  );

  const labels: Record<string, readonly FilterOption[]> = {};
  const unavailable: string[] = [];

  for (const [accessor, options] of entries) {
    if (options) {
      labels[accessor] = options;
    } else {
      unavailable.push(accessor);
    }
  }

  return { labels, unavailable };
}

function useDirectoryLabels(
  accessor: ReferenceAccessor,
  wanted: boolean,
): ReferenceLabels {
  const [loaded, setLoaded] = useState(NO_REFERENCE_LABELS);
  const pending = wanted && !loaded.labels[accessor];

  useEffect(() => {
    if (!pending) {
      return () => undefined;
    }

    const controller = new AbortController();

    runDetached(
      (async () => {
        const next = await loadReferenceLabels({
          accessors: [accessor],
          signal: controller.signal,
        });

        if (!controller.signal.aborted) {
          setLoaded(next);
        }
      })(),
    );

    return () => controller.abort();
  }, [accessor, pending]);

  return loaded;
}

export function useReferenceLabels(
  accessors: readonly string[],
): ReferenceLabels {
  const missionaries = useDirectoryLabels(
    "missionaryId",
    accessors.includes("missionaryId"),
  );

  const funds = useDirectoryLabels("fundId", accessors.includes("fundId"));

  return useMemo(
    () => ({
      labels: { ...missionaries.labels, ...funds.labels },
      unavailable: [...missionaries.unavailable, ...funds.unavailable],
    }),
    [missionaries, funds],
  );
}
