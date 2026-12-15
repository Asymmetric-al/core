"use client";

import { ownApiFetch } from "@asym/database/own-api";
import { useEffect, useState } from "react";
import { z } from "zod";

import { runDetached } from "../../../../../../lib/detached";
import { isString } from "../../../../../../lib/value-guards";

import type { JsonBodyObject } from "../../../../../../lib/value-guards";
import type { RelationshipFilterOptions } from "./payload-where-filters";
import type { FilterOption } from "@asym/ui/components/shadcn/data-table";

/** As many as the create flows offer to choose from. */
const REFERENCE_LIMIT = 200;

type ReferenceAccessor = "missionaryId" | "fundId";

type ReferenceSource = {
  /** What the cells name: the column's heading once names show. */
  title: string;
  url: string;
  read: (response: Response) => Promise<FilterOption[]>;
};

const missionaryRowSchema = z.object({
  id: z.string(),
  profile: z
    .object({
      full_name: z.string().optional().catch(undefined),
      display_name: z.string().optional().catch(undefined),
    })
    .nullish()
    .catch(undefined),
});

const missionariesBodySchema = z.object({
  missionaries: z
    .array(missionaryRowSchema.optional().catch(undefined))
    .optional(),
});

const fundRowSchema = z.object({
  id: z.string(),
  name: z.string().optional().catch(undefined),
});

const fundsBodySchema = z.object({
  funds: z.array(fundRowSchema.optional().catch(undefined)).optional(),
});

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
    url: `/api/admin/missionaries?limit=${REFERENCE_LIMIT}`,
    read: async (response) => {
      const parsed = missionariesBodySchema.safeParse(await response.json());

      if (!parsed.success) {
        return [];
      }

      return (parsed.data.missionaries ?? []).flatMap((row) => {
        if (!row) {
          return [];
        }

        const label =
          row.profile?.full_name?.trim() ||
          row.profile?.display_name?.trim() ||
          "";

        return label ? [{ value: row.id, label }] : [];
      });
    },
  },
  fundId: {
    title: "Fund",
    url: `/api/admin/funds?limit=${REFERENCE_LIMIT}`,
    read: async (response) => {
      const parsed = fundsBodySchema.safeParse(await response.json());

      if (!parsed.success) {
        return [];
      }

      return (parsed.data.funds ?? []).flatMap((row) => {
        if (!row) {
          return [];
        }

        const label = row.name?.trim() ?? "";

        return label ? [{ value: row.id, label }] : [];
      });
    },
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

/**
 * A reference-ID column whose names have loaded: its cells show names, so
 * it is headed by the record it names. It keeps its sort, which Payload can
 * only apply to the stored ID, so every sort surface says the order is by
 * ID (a sorted header reads "Missionary (by ID)", the phone Sort menu offers
 * "Missionary ID"). Until names load, or when the viewer may not read the
 * list, its cells show IDs and it stays the ID column Payload describes. Either way its filter matches the stored ID, under the field's
 * own label ("Missionary ID"): the names list is capped, so a filter by
 * name could not reach every record or show every applied ID.
 */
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
  fetcher?: (path: string, init?: RequestInit) => Promise<Response>;
  signal?: AbortSignal;
}): Promise<RelationshipFilterOptions> {
  const entries = await Promise.all(
    accessors.flatMap((accessor) => {
      const source = referenceSource(accessor);

      if (!source) {
        return [];
      }

      return [
        (async (): Promise<readonly [string, readonly FilterOption[]]> => {
          try {
            const response = await fetcher(source.url, {
              credentials: "include",
              signal,
            });

            if (!response.ok) {
              return [accessor, []];
            }

            return [accessor, await source.read(response)];
          } catch {
            return [accessor, []];
          }
        })(),
      ];
    }),
  );

  const result: Record<string, readonly FilterOption[]> = {};

  for (const [accessor, options] of entries) {
    result[accessor] = options;
  }

  return result;
}

/** Loaded names for the list's reference-ID columns, once per set. */
export function useReferenceLabels(
  accessors: readonly string[],
): RelationshipFilterOptions {
  const wanted = accessors.filter(isReferenceColumn);
  const key = wanted.join(",");
  const [labels, setLabels] = useState<RelationshipFilterOptions>({});

  useEffect(() => {
    if (!key) {
      return () => undefined;
    }

    const controller = new AbortController();

    runDetached(
      (async () => {
        const loaded = await loadReferenceLabels({
          accessors: key.split(","),
          signal: controller.signal,
        });

        if (!controller.signal.aborted) {
          setLabels(loaded);
        }
      })(),
    );

    return () => controller.abort();
  }, [key]);

  return labels;
}
