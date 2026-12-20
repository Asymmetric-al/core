import { z } from "zod";

import { ApiHttpError } from "../../shared/http-errors";

import type { RequestSessionClient } from "../../shared/request-session-client";

export const CRM_LOOKUP_CHUNK_SIZE = 150;

type DirectoryClient = Pick<RequestSessionClient, "rpc">;

const nullableString = z
  .string()
  .nullable()
  .optional()
  .transform((value) => value ?? null);

const directoryRowSchema = z.object({
  profile_id: z.string().min(1),
  display_name: nullableString,
  email: nullableString,
});

const directoryRowsSchema = z.array(directoryRowSchema);

const missionaryLabelRowSchema = z.object({
  id: z.string().min(1),
  profile_id: nullableString,
  member_profile_id: nullableString,
  display_name: nullableString,
  email: nullableString,
});

const missionaryLabelRowsSchema = z.array(missionaryLabelRowSchema);

export type CrmMemberDirectoryEntry = {
  name: string | null;
  email: string | null;
};

export async function loadCrmMemberDirectory(
  client: DirectoryClient,
  tenantId: string,
  profileIds: readonly string[],
) {
  const ids = [...new Set(profileIds)];

  const pages = await Promise.all(
    Array.from(
      { length: Math.ceil(ids.length / CRM_LOOKUP_CHUNK_SIZE) },
      async (_, page) => {
        const { data, error } = await client.rpc("tenant_member_directory", {
          p_tenant_id: tenantId,
          p_profile_ids: ids.slice(
            page * CRM_LOOKUP_CHUNK_SIZE,
            (page + 1) * CRM_LOOKUP_CHUNK_SIZE,
          ),
        });

        if (error) {
          throw new ApiHttpError(500, error.message);
        }

        const parsed = directoryRowsSchema.safeParse(data ?? []);

        if (!parsed.success) {
          throw new ApiHttpError(500, "Invalid tenant member directory row.");
        }

        return parsed.data;
      },
    ),
  );

  return new Map<string, CrmMemberDirectoryEntry>(
    pages
      .flat()
      .map((row) => [
        row.profile_id,
        { name: row.display_name, email: row.email },
      ]),
  );
}

export async function loadCrmMemberLabels(
  client: DirectoryClient,
  tenantId: string,
  profileIds: readonly string[],
) {
  const ids = [...new Set(profileIds)];
  const labels = new Map(ids.map((id) => [id, "Former member"]));

  for (const [id, entry] of await loadCrmMemberDirectory(
    client,
    tenantId,
    ids,
  )) {
    labels.set(id, entry.name || entry.email || "Member");
  }

  return labels;
}

export async function loadCrmMissionaryLabels(
  client: DirectoryClient,
  tenantId: string,
  missionaryIds: readonly string[],
) {
  const labels = new Map<string, string | null>();
  const ids = [...new Set(missionaryIds)];

  for (let offset = 0; offset < ids.length; offset += CRM_LOOKUP_CHUNK_SIZE) {
    const { data, error } = await client.rpc("crm_missionary_labels", {
      p_tenant_id: tenantId,
      p_ids: ids.slice(offset, offset + CRM_LOOKUP_CHUNK_SIZE),
    });

    if (error) {
      throw new ApiHttpError(500, error.message);
    }

    const parsed = missionaryLabelRowsSchema.safeParse(data ?? []);

    if (!parsed.success) {
      throw new ApiHttpError(500, "Invalid CRM missionary label row.");
    }

    for (const row of parsed.data) {
      const name = row.member_profile_id
        ? row.display_name || row.email || "Member"
        : "Former member";

      labels.set(row.id, row.profile_id ? name : null);
    }
  }

  return labels;
}
