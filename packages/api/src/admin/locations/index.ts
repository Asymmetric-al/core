import { rpcArgs } from "@asym/database/types";
import type { Json } from "@asym/database/types";
import { NextResponse } from "next/server";
import { z } from "zod";

import { runCommand } from "../../shared/command-rpc";
import { ApiHttpError, ensureJsonBody } from "../../shared/http-errors";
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

const DIRECTORY_PAGE = 200;
const DIRECTORY_MAX_PAGES = 50;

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
  const names: { id: string; full_name: string }[] = [];

  for (let page = 0; page < DIRECTORY_MAX_PAGES; page += 1) {
    const { data, error } = await sessionClient.rpc(
      "admin_missionary_directory_rows",
      { p_limit: DIRECTORY_PAGE, p_offset: page * DIRECTORY_PAGE },
    );

    if (error) {
      throw new ApiHttpError(500, error.message);
    }

    const rows = z.array(directoryRowSchema).parse(data ?? []);

    for (const row of rows) {
      names.push({
        id: row.id,
        full_name:
          row.full_name?.trim() ||
          row.display_name?.trim() ||
          "Unnamed missionary",
      });
    }

    if (rows.length < DIRECTORY_PAGE) {
      break;
    }
  }

  return names.sort((left, right) =>
    left.full_name.localeCompare(right.full_name),
  );
}

export const GET = withOperation(
  async ({ sessionClient, auth }) => {
    const { data: locations, error } = await sessionClient
      .from("locations")
      .select(locationSelect)
      .eq("tenant_id", auth.tenantId)
      .order("sort_key", { ascending: true })
      .order("title", { ascending: true });

    if (error) {
      throw new ApiHttpError(500, error.message);
    }

    return NextResponse.json({
      locations: locations ?? [],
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
