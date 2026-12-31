"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { z } from "zod";
import { ownApiFetch } from "@asym/database/own-api";
import { runDetached } from "../detached";
import {
  partyViewSchema,
  partyViewsResponseSchema,
} from "../types/crm-parties";
import type {
  PartyDefinition,
  PartyView,
  PartyViewsResponse,
  PartyViewTableId,
} from "../types/crm-parties";
import { useListLoadOptions } from "../load-failure";
import { ADMIN_CRM_RECORDS_QUERY_KEY } from "./admin-crm-detail";

const root = "/api/admin/crm/table-preferences";

export type PartyViewEdit =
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

function sameViewId(
  a: string | null | undefined,
  b: string | null | undefined,
) {
  return Boolean(a && b && a.toLowerCase() === b.toLowerCase());
}

function compareText(a: string, b: string) {
  if (a < b) {
    return -1;
  }

  return a > b ? 1 : 0;
}

function compareViews(a: PartyView, b: PartyView) {
  if (a.isSystem !== b.isSystem) {
    return a.isSystem ? -1 : 1;
  }

  if (a.position !== b.position) {
    if (a.position === null) {
      return 1;
    }

    if (b.position === null) {
      return -1;
    }

    return a.position - b.position;
  }

  return compareText(a.name, b.name) || compareText(a.id, b.id);
}

export function applyPartyViewWrite(
  current: PartyViewsResponse,
  edit: PartyViewEdit,
  saved: PartyView | null,
): PartyViewsResponse {
  let views = current.views;
  let userDefaultViewId = current.userDefaultViewId;
  let tenantDefaultViewId = current.tenantDefaultViewId;

  if ((edit.action === "create" || edit.action === "update") && saved) {
    views = [
      ...views.filter((view) => !sameViewId(view.id, saved.id)),
      saved,
    ].sort(compareViews);
  } else if (edit.action === "delete") {
    views = views.filter((view) => !sameViewId(view.id, edit.id));

    if (sameViewId(userDefaultViewId, edit.id)) {
      userDefaultViewId = null;
    }

    if (sameViewId(tenantDefaultViewId, edit.id)) {
      tenantDefaultViewId = null;
    }
  } else if (edit.action === "personal") {
    userDefaultViewId = edit.activeViewId;
  } else if (edit.action === "organization") {
    tenantDefaultViewId = edit.activeViewId;
  }

  const personal = views.find((view) => sameViewId(view.id, userDefaultViewId));

  const organization = views.find(
    (view) => view.isSystem && sameViewId(view.id, tenantDefaultViewId),
  );

  const first =
    views.find((view) => view.isSystem && view.definition !== null) ??
    views.find((view) => view.isSystem);

  return {
    ...current,
    views,
    defaultViewId:
      (personal ?? organization ?? first)?.id ?? current.defaultViewId,
    userDefaultViewId: personal?.id ?? null,
    tenantDefaultViewId: organization?.id ?? null,
  };
}

function requestFor(tableId: PartyViewTableId, edit: PartyViewEdit) {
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

export function partyViewErrorMessage(
  edit: PartyViewEdit,
  status: number,
  details: z.infer<typeof failure> | undefined,
) {
  if (status === 403) {
    return {
      message:
        edit.action === "organization"
          ? "You can't choose the view for everyone."
          : "You can't change views here any more.",
      conflict: false,
    };
  }

  if (details?.code === "view_changed" || status === 404) {
    return {
      message:
        "This view was changed in another tab. Try again to replace it, or save yours as a new view.",
      conflict: true,
    };
  }

  if (status >= 500) {
    return {
      message: "Couldn't save your changes. Try again.",
      conflict: false,
    };
  }

  return {
    message: details?.error || "Couldn't save your changes. Try again.",
    conflict: false,
  };
}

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

async function save(tableId: PartyViewTableId, edit: PartyViewEdit) {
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

    if (
      edit.action === "delete" &&
      (response.status === 404 ||
        (response.status === 409 && details?.code === "view_changed"))
    ) {
      return null;
    }

    const { message, conflict } = partyViewErrorMessage(
      edit,
      response.status,
      details,
    );

    throw new PartyViewError(message, response.status, conflict);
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
        throw new PartyViewError("Couldn't load views.", response.status);
      }

      return partyViewsResponseSchema
        .refine((result) => result.tableId === tableId)
        .parse(await response.json());
    },
  });

  const mutation = useMutation({
    networkMode: "always",
    mutationFn: async (edit: PartyViewEdit) => await save(tableId, edit),
    onSuccess: (saved, edit) => {
      client.setQueryData<PartyViewsResponse>(queryKey, (current) =>
        current ? applyPartyViewWrite(current, edit, saved) : current,
      );
      runDetached(client.invalidateQueries({ queryKey }));
    },
    onError: async (error) => {
      if (
        error instanceof PartyViewError &&
        (error.status === 403 || error.status === 404 || error.status === 409)
      ) {
        await client.refetchQueries({ queryKey });
      }
    },
  });

  return {
    query,
    mutation,
    readCached: () => client.getQueryData<PartyViewsResponse>(queryKey),
  };
}
