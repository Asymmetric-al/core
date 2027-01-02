"use client";

import { budgetLimit } from "@asym/lib/cms/capacity-profile";
import { useConfig } from "@payloadcms/ui";
import { isFieldDisabled } from "payload/shared";
import { useEffect, useEffectEvent, useMemo, useState } from "react";
import { z } from "zod";

import { runDetached } from "../../../../../../lib/detached";
import {
  isJsonBodyRecord,
  isNumber,
  isString,
} from "../../../../../../lib/value-guards";
import { buildPageAddressMap } from "../../../../../cms/page-address";
import { fetchStudioSites } from "../../../sites/studio-sites";

import type { JsonBodyValue } from "../../../../../../lib/value-guards";
import type { RelationshipFilterOptions } from "./payload-where-filters";
import type { FilterOption } from "@asym/ui/components/shadcn/data-table";
import type { ClientField } from "payload";

/** Enough documents to choose from in a filter (tenants, authors…). */
const OPTION_LIMIT = budgetLimit("studio.listRows");

export type RelationshipFieldInput = ClientField | JsonBodyValue;

const relationshipFieldSchema = z.object({
  type: z.literal("relationship"),
  name: z.string().min(1),
  relationTo: z.string(),
  admin: z
    .object({
      hidden: z.boolean().optional(),
      disabled: z.unknown().optional(),
    })
    .nullish(),
});

const relationshipDocsBodySchema = z.object({
  docs: z.array(z.unknown()).optional(),
});

/** Top-level relationships to a single collection, keyed by field name. */
export function filterableRelationships(
  fields: readonly RelationshipFieldInput[],
): { name: string; relationTo: string }[] {
  return fields.flatMap((raw) => {
    const parsed = relationshipFieldSchema.safeParse(raw);

    if (
      !parsed.success ||
      parsed.data.admin?.hidden ||
      isFieldDisabled(parsed.data, "filter")
    ) {
      return [];
    }

    return [{ name: parsed.data.name, relationTo: parsed.data.relationTo }];
  });
}

/**
 * Loads the documents each relationship can point at, as filter options
 * (label from the related collection's title field, value its id), through
 * Payload's REST API with the signed-in user's access. A collection that
 * fails to load offers no options rather than failing the list.
 *
 * The address is Payload's REST route (`apiURL`, from Payload's
 * `serverURL` and `routes.api`), not the app's own API, so it is called
 * with the global `fetch` directly, where the own-API lint rule can read it
 * (AL-2675). A test passes its own `fetcher`.
 */
export async function loadRelationshipFilterOptions({
  relationships,
  apiURL,
  titleFieldOf,
  fetcher,
  signal,
}: {
  relationships: readonly { name: string; relationTo: string }[];
  apiURL: string;
  titleFieldOf: (collectionSlug: string) => string;
  fetcher?: typeof fetch;
  signal?: AbortSignal;
}): Promise<RelationshipFilterOptions> {
  const entries = await Promise.all(
    relationships.map(
      async ({
        name,
        relationTo,
      }): Promise<readonly [string, readonly FilterOption[]]> => {
        if (relationTo === "site-presentations") {
          try {
            const sites = await fetchStudioSites({ apiURL, fetcher, signal });

            return [name, sites.map(({ id, label }) => ({ label, value: id }))];
          } catch {
            return [name, []];
          }
        }

        const titleField = titleFieldOf(relationTo);

        const params = new URLSearchParams({
          depth: "0",
          limit: String(OPTION_LIMIT),
          sort: titleField,
          [`select[${titleField}]`]: "true",
        });

        if (relationTo === "pages") {
          params.set("select[slug]", "true");
          params.set("select[parentPage]", "true");
          params.set("draft", "true");
        }

        try {
          const url = `${apiURL}/${encodeURIComponent(relationTo)}?${params}`;
          const init: RequestInit = { credentials: "include", signal };

          const response = await (fetcher
            ? fetcher(url, init)
            : fetch(url, init));

          if (!response.ok) {
            return [name, []];
          }

          const parsed = relationshipDocsBodySchema.safeParse(
            await response.json(),
          );

          if (!parsed.success) {
            return [name, []];
          }

          const rawDocs = (parsed.data.docs ?? []).filter(isJsonBodyRecord);

          const pageAddresses =
            relationTo === "pages"
              ? buildPageAddressMap(
                  rawDocs.map((rawDoc) => ({
                    id:
                      isString(rawDoc.id) || isNumber(rawDoc.id)
                        ? rawDoc.id
                        : undefined,
                    slug: isString(rawDoc.slug) ? rawDoc.slug : undefined,
                    parentPage:
                      isString(rawDoc.parentPage) || isNumber(rawDoc.parentPage)
                        ? rawDoc.parentPage
                        : null,
                  })),
                )
              : null;

          const options: FilterOption[] = rawDocs.flatMap((rawDoc) => {
            const rawId = rawDoc.id;

            if (!isString(rawId) && !isNumber(rawId)) {
              return [];
            }

            const id = String(rawId);
            const title = rawDoc[titleField];

            const baseLabel =
              isString(title) && title.trim() ? title : `#${id}`;

            const address = pageAddresses?.get(id.toLowerCase());

            return [
              {
                label: address ? `${baseLabel} (${address})` : baseLabel,
                value: id,
              },
            ];
          });

          return [name, options];
        } catch {
          return [name, []];
        }
      },
    ),
  );

  const result: Record<string, readonly FilterOption[]> = {};

  for (const [name, options] of entries) {
    result[name] = options;
  }

  return result;
}

/** Relationship filter options for a collection's fields, loaded once. */
export function useRelationshipFilterOptions(
  fields: readonly RelationshipFieldInput[],
): RelationshipFilterOptions {
  const { config, getEntityConfig } = useConfig();

  const relationships = useMemo(
    () => filterableRelationships(fields),
    [fields],
  );

  const key = relationships
    .map(({ name, relationTo }) => `${name}:${relationTo}`)
    .join(",");

  const apiURL = `${config?.serverURL ?? ""}${config?.routes?.api ?? "/api"}`;
  const [options, setOptions] = useState<RelationshipFilterOptions>({});

  // Reads this render's relationships and Payload config without making them
  // dependencies: rebuilt `fields` or a rebuilt config with the same
  // relationships (the same `key`) must not load the options again.
  const loadOptions = useEffectEvent((url: string, signal: AbortSignal) =>
    loadRelationshipFilterOptions({
      relationships,
      apiURL: url,
      titleFieldOf: (collectionSlug) => {
        const entity = getEntityConfig?.({ collectionSlug });

        return entity?.admin?.useAsTitle ?? "id";
      },
      signal,
    }),
  );

  useEffect(() => {
    if (key === "") {
      return () => undefined;
    }

    const controller = new AbortController();

    runDetached(
      (async () => {
        const loaded = await loadOptions(apiURL, controller.signal);

        if (!controller.signal.aborted) {
          setOptions(loaded);
        }
      })(),
    );

    return () => controller.abort();
  }, [key, apiURL]);

  return options;
}

/**
 * The label of a related document from the loaded options, given the id (or
 * a populated document) stored on a row; null while the option is unknown.
 */
export function relationshipLabel(
  value: JsonBodyValue,
  options: readonly FilterOption[] | undefined,
): string | null {
  if (!options || value === null || value === undefined) {
    return null;
  }

  const rawId = isJsonBodyRecord(value) && "id" in value ? value.id : value;

  if (!isString(rawId) && !isNumber(rawId)) {
    return null;
  }

  const id = String(rawId);
  const match = options.find((option) => option.value === id);

  return match ? match.label : null;
}
