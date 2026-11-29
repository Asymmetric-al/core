import { ownApiFetch } from "@asym/database/own-api";
import { readRouteRefusal } from "@asym/database/worker-record-state";

import type { EditDonorFormValues } from "./edit-donor-form-model";

export type DonorActivityType = "note" | "call" | "meeting" | "email";
export type DonorMutationResult =
  { ok: true } | { ok: false; error: unknown; status?: number; code?: string };

function readDonorMutationRefusal(response: Response) {
  return readRouteRefusal(
    response,
    `Donor mutation failed with status ${response.status}`,
  );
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
