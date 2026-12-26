import { rpcArgs } from "@asym/database/types";
import type { Json } from "@asym/database/types";
import { NextResponse } from "next/server";
import { z } from "zod";

import { runCommand } from "../../shared/command-rpc";
import { ApiHttpError, ensureJsonBody } from "../../shared/http-errors";
import { readAllPages } from "../../shared/read-all-pages";
import { withOperation } from "../../shared/with-operation";

import type { RequestSessionClient } from "../../shared/request-session-client";

const locationSelect = `
  id,
  tenant_id,
  title,
  lat,
  lng,
  type,
  linked_id,
  summary,
  image_public_id,
  status,
  sort_key,
  created_at,
  updated_at
`;

const locationMutationSchema = z.object({
  id: z.guid().optional(),
  title: z.string().trim().min(1, "Title is required"),
  lat: z
    .number("Latitude must be a number")
    .min(-90, "Latitude must be at least -90")
    .max(90, "Latitude must be at most 90"),
  lng: z
    .number("Longitude must be a number")
    .min(-180, "Longitude must be at least -180")
    .max(180, "Longitude must be at most 180"),
  type: z.enum(["missionary", "project", "custom", "partner"]),
  linked_id: z.string().trim().min(1).nullable().optional(),
  summary: z.string().trim().max(5000).nullable().optional(),
  status: z.enum(["draft", "published"]),
});

const deleteLocationSchema = z.object({
  id: z.guid(),
});

const directoryRowSchema = z.object({
  id: z.string(),
  full_name: z.string().nullable(),
  display_name: z.string().nullable(),
});

async function readMissionaryNames(sessionClient: RequestSessionClient) {
  const names = new Map<string, string>();
  let offset = 0;
  let known = -1;

  while (names.size > known) {
    known = names.size;

    const { data, error } = await sessionClient
      .rpc("admin_missionary_directory_rows", {
        p_limit: null,
        p_offset: offset,
      })
      .select("id,full_name,display_name");

    if (error) {
      throw new ApiHttpError(500, error.message);
    }

    const rows = z.array(directoryRowSchema).parse(data ?? []);
    offset += rows.length;

    for (const row of rows) {
      names.set(
        row.id,
        row.full_name?.trim() ||
          row.display_name?.trim() ||
          "Unnamed missionary",
      );
    }
  }

  return Array.from(names, ([id, full_name]) => ({ id, full_name })).sort(
    (left, right) => left.full_name.localeCompare(right.full_name),
  );
}

export const GET = withOperation(
  async ({ sessionClient, auth }) => {
    const locations = await readAllPages(async (from, to) => {
      const page = await sessionClient
        .from("locations")
        .select(locationSelect)
        .eq("tenant_id", auth.tenantId)
        .order("sort_key", { ascending: true })
        .order("title", { ascending: true })
        .order("id", { ascending: true })
        .range(from, to);

      if (page.error) {
        throw new ApiHttpError(500, page.error.message);
      }

      return page;
    });

    return NextResponse.json({
      locations,
      linkedEntities: {
        missionaries: await readMissionaryNames(sessionClient),
        projects: [],
      },
    });
  },
  { capability: "admin.dashboard.access" },
);

export const POST = withOperation(
  async ({ sessionClient, auth, request }) => {
    const body = locationMutationSchema.parse(await ensureJsonBody(request));

    const location = await runCommand<Json>(
      sessionClient.rpc(
        "upsert_admin_location",
        rpcArgs("upsert_admin_location", {
          p_tenant_id: auth.tenantId,
          p_location_id: body.id ?? null,
          p_title: body.title,
          p_lat: body.lat,
          p_lng: body.lng,
          p_type: body.type,
          p_linked_id: body.linked_id ?? null,
          p_summary: body.summary ?? null,
          p_status: body.status,
        }),
      ),
      {
        notFound: "Location not found",
        fallback: "Location save failed",
        hints: {
          linked_record_not_found:
            "The linked record was not found. Choose another one and save again.",
        },
      },
    );

    return NextResponse.json({ location });
  },
  { capability: "admin.dashboard.access" },
);

export const DELETE = withOperation(
  async ({ sessionClient, auth, request }) => {
    const body = deleteLocationSchema.parse(await ensureJsonBody(request));
    await runCommand(
      sessionClient.rpc("delete_admin_location", {
        p_tenant_id: auth.tenantId,
        p_location_id: body.id,
      }),
      { notFound: "Location not found", fallback: "Location delete failed" },
    );

    return NextResponse.json({ success: true });
  },
  { capability: "admin.dashboard.access" },
);
