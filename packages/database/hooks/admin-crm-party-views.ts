"use client";

import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { z } from "zod";
import { ownApiFetch } from "@asym/database/own-api";
import {
  partyViewSchema,
  partyViewsResponseSchema,
} from "../types/crm-parties";
import type { PartyDefinition, PartyViewTableId } from "../types/crm-parties";
import { useListLoadOptions } from "../load-failure";
import { ADMIN_CRM_RECORDS_QUERY_KEY } from "./admin-crm-detail";

const root = "/api/admin/crm/table-preferences";

type Edit =
  | { action: "create"; name: string; definition: PartyDefinition }
  | {
      action: "update";
      id: string;
      expectedUpdatedAt: string;
      name?: string;
      definition?: PartyDefinition;
    }
  | { action: "delete"; id: string }
  | { action: "personal" | "organization"; activeViewId: string | null };

function requestFor(tableId: PartyViewTableId, edit: Edit) {
  switch (edit.action) {
    case "create": {
      return {
        path: "/views",
        method: "POST",
        body: { tableId, name: edit.name, definition: edit.definition },
      };
    }

    case "update": {
      return {
        path: `/views/${edit.id}`,
        method: "PUT",
        body: {
          tableId,
          name: edit.name,
          definition: edit.definition,
          expectedUpdatedAt: edit.expectedUpdatedAt,
        },
      };
    }

    case "delete": {
      return { path: `/views/${edit.id}?tableId=${tableId}`, method: "DELETE" };
    }

    case "personal":
    case "organization": {
      return {
        path: edit.action === "organization" ? "/tenant-default" : "",
        method: "PUT",
        body: { tableId, activeViewId: edit.activeViewId },
      };
    }

    default: {
      throw new Error("Invalid view change.");
    }
  }
}

const failure = z.object({
  code: z.string().optional(),
  error: z.string().optional(),
});

export class PartyViewError extends Error {
  readonly status: number;
  readonly conflict: boolean;
  constructor(message: string, status: number, conflict = false) {
    super(message);
    this.name = "PartyViewError";
    this.status = status;
    this.conflict = conflict;
  }
}

async function save(tableId: PartyViewTableId, edit: Edit) {
  const { path, method, body } = requestFor(tableId, edit);

  const response = await ownApiFetch(root + path, {
    method,
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

  if (!response.ok) {
    const details = failure.safeParse(
      await response.json().catch(() => null),
    ).data;

    const conflict =
      details?.code === "view_changed" || response.status === 404;

    throw new PartyViewError(
      conflict
        ? "This view changed or was deleted in another tab. You can save your work as a new view."
        : (details?.error ?? "Couldn’t save your changes. Try again."),
      response.status,
      conflict,
    );
  }

  if (edit.action === "create" || edit.action === "update") {
    return z.object({ view: partyViewSchema }).parse(await response.json())
      .view;
  }

  return null;
}

export function useCrmPartyViews(tableId: PartyViewTableId) {
  const client = useQueryClient();
  const queryKey = [...ADMIN_CRM_RECORDS_QUERY_KEY, "views", tableId];

  const query = useQuery({
    ...useListLoadOptions(queryKey, 0),
    queryKey,
    gcTime: 0,
    staleTime: Infinity,
    refetchOnWindowFocus: false,
    queryFn: async ({ signal }) => {
      const response = await ownApiFetch(`${root}/views?tableId=${tableId}`, {
        credentials: "same-origin",
        cache: "no-store",
        signal,
      });

      if (!response.ok) {
        throw new PartyViewError("Couldn’t load views.", response.status);
      }

      return partyViewsResponseSchema
        .refine((result) => result.tableId === tableId)
        .parse(await response.json());
    },
  });

  const mutation = useMutation({
    mutationFn: async (edit: Edit) => await save(tableId, edit),
    onSuccess: async () => await client.invalidateQueries({ queryKey }),
  });

  return { query, mutation };
}
