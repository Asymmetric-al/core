import { ownApiFetch } from "@asym/database/own-api";
import { readRouteRefusal } from "@asym/database/worker-record-state";

import type { EditDonorPatch } from "./edit-donor-form-model";

export type DonorActivityType = "note" | "call" | "meeting" | "email";

export type DonorMutationResult =
  | { ok: true }
  | { ok: false; error: unknown; status?: number; code?: string };

function readDonorMutationRefusal(response: Response) {
  return readRouteRefusal(
    response,
    `Donor mutation failed with status ${response.status}`,
  );
}

async function requestDonorMutation(
  donorId: string,
  pathSuffix: string,
  init: Omit<RequestInit, "headers"> & { headers?: Record<string, string> },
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

      const refusal: DonorMutationResult = {
        ok: false,
        error,
        status: response.status,
      };

      if (code) {
        refusal.code = code;
      }

      return refusal;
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
  idempotencyKey: string;
}): Promise<DonorMutationResult> {
  return requestDonorMutation(options.donorId, "/activities", {
    method: "POST",
    headers: { "Idempotency-Key": options.idempotencyKey },
    body: JSON.stringify({
      activityType: options.activityType,
      note: options.note,
    }),
  });
}

export function updateDonorDetails(options: {
  donorId: string;
  value: EditDonorPatch;
}): Promise<DonorMutationResult> {
  return requestDonorMutation(options.donorId, "", {
    method: "PATCH",
    body: JSON.stringify(options.value),
  });
}

export function setPartnerUpdateAccess(options: {
  donorId: string;
  removed: boolean;
}): Promise<DonorMutationResult> {
  return requestDonorMutation(options.donorId, "/update-access", {
    method: "PUT",
    body: JSON.stringify({ removed: options.removed }),
  });
}
