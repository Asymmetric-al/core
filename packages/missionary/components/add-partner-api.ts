"use client";

import { ownApiFetch } from "@asym/database/own-api";
import { readRouteRefusal } from "@asym/database/worker-record-state";

import { partnerIntent, toPartnerCommandBody } from "./add-partner-form-model";
import type { PartnerFormValues } from "./add-partner-form-model";

export type AddedPartner = {
  donorId: string;
  partyId: string;
  duplicate: boolean;
};

export class AddPartnerRefused extends Error {
  readonly status: number;
  readonly code: string | undefined;

  constructor(status: number, code?: string) {
    super(`Add Partner was refused with status ${status}`);
    this.name = "AddPartnerRefused";
    this.status = status;
    this.code = code;
  }
}

async function refusalCode(response: Response) {
  return (await readRouteRefusal(response, "")).code;
}

const submissionKeys = new Map<string, string>();
const inFlight = new Map<string, Promise<AddedPartner>>();

async function submit(
  intent: string,
  values: PartnerFormValues,
): Promise<AddedPartner> {
  const key = submissionKeys.get(intent) ?? crypto.randomUUID();
  submissionKeys.set(intent, key);

  const response = await ownApiFetch("/api/missionary/donors", {
    method: "POST",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/json",
      "Idempotency-Key": key,
    },
    body: JSON.stringify(toPartnerCommandBody(values)),
  });

  if (response.status >= 400 && response.status < 500) {
    submissionKeys.delete(intent);
  }

  if (!response.ok) {
    throw new AddPartnerRefused(response.status, await refusalCode(response));
  }

  const payload = (await response.json()) as Partial<AddedPartner> | null;

  if (
    typeof payload?.donorId !== "string" ||
    typeof payload.partyId !== "string" ||
    payload.donorId.length === 0 ||
    payload.partyId.length === 0
  ) {
    throw new TypeError("Add Partner answered without the stored partner");
  }

  submissionKeys.delete(intent);

  return {
    donorId: payload.donorId,
    partyId: payload.partyId,
    duplicate: payload.duplicate === true,
  };
}

export function addPartner(values: PartnerFormValues): Promise<AddedPartner> {
  const intent = partnerIntent(values);
  const running = inFlight.get(intent);

  if (running) {
    return running;
  }

  const request = submit(intent, values).finally(() => {
    inFlight.delete(intent);
  });

  inFlight.set(intent, request);

  return request;
}
