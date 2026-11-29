import { ownApiFetch } from "@asym/database/own-api";

import type { EditDonorFormValues } from "./edit-donor-form-model";

export type DonorActivityType = "note" | "call" | "meeting" | "email";
export type DonorMutationResult =
  { ok: true } | { ok: false; error: unknown; status?: number; code?: string };

async function readDonorMutationRefusal(response: Response) {
  const fallback = `Donor mutation failed with status ${response.status}`;
  try {
    const body = (await response.json()) as { error?: unknown; code?: unknown };
    return {
      error:
        typeof body.error === "string" && body.error.length > 0
          ? body.error
          : fallback,
      code: typeof body.code === "string" ? body.code : undefined,
    };
  } catch {
    return { error: fallback, code: undefined };
  }
}

async function requestDonorMutation(
  donorId: string,
  pathSuffix: string,
  init: RequestInit,
): Promise<DonorMutationResult> {
  try {
    const response = await ownApiFetch(
      `/api/missionary/donors/${encodeURIComponent(donorId)}${pathSuffix}`,
      {
        ...init,
        headers: {
          "Content-Type": "application/json",
          ...init.headers,
        },
      },
    );

    if (!response.ok) {
      const { error, code } = await readDonorMutationRefusal(response);
      return {
        ok: false,
        error,
        status: response.status,
        ...(code ? { code } : {}),
      };
    }

    return { ok: true };
  } catch (error) {
    return { ok: false, error };
  }
}

export function insertDonorActivity(options: {
  donorId: string;
  activityType: DonorActivityType;
  note: string;
}): Promise<DonorMutationResult> {
  return requestDonorMutation(options.donorId, "/activities", {
    method: "POST",
    body: JSON.stringify({
      activityType: options.activityType,
      note: options.note,
    }),
  });
}

export function updateDonorTags(options: {
  donorId: string;
  tags: string[];
}): Promise<DonorMutationResult> {
  return requestDonorMutation(options.donorId, "", {
    method: "PATCH",
    body: JSON.stringify({ tags: options.tags }),
  });
}

export function updateDonorDetails(options: {
  donorId: string;
  value: EditDonorFormValues;
}): Promise<DonorMutationResult> {
  return requestDonorMutation(options.donorId, "", {
    method: "PATCH",
    body: JSON.stringify(options.value),
  });
}
