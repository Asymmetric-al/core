import { randomUUID } from "node:crypto";

import { z } from "zod";

import { fingerprintOf, openSealedMail, sealMail } from "../crypto";
import type { SealedMail } from "../crypto";

export interface ReceivingSecretPlace {
  tenantId: string;
  environment: string;
  purpose: "receiving_key" | "signing_secret";
  id: string;
}

export const storedSecretSchema = z.object({
  id: z.guid(),
  sealed: z.string(),
  key_id: z.string(),
});

export type StoredSecret = z.infer<typeof storedSecretSchema>;

export interface NewSecret extends StoredSecret {
  fingerprint: string;
}

const associatedDataFor =
  ({ tenantId, environment, purpose, id }: ReceivingSecretPlace) =>
  (keyId: string) =>
    JSON.stringify([
      "mail_receiving_secret@1",
      tenantId,
      environment,
      purpose,
      id,
      keyId,
    ]);

export const sealReceivingSecret = (
  plain: string,
  place: ReceivingSecretPlace,
): SealedMail => sealMail(plain, associatedDataFor(place));

export function sealNewSecret(
  plain: string,
  place: Omit<ReceivingSecretPlace, "id">,
  id: string = randomUUID(),
): NewSecret {
  const { sealed, keyId } = sealReceivingSecret(plain, { ...place, id });

  return { id, sealed, key_id: keyId, fingerprint: fingerprintOf(plain) };
}

export const openReceivingSecret = (
  secret: SealedMail,
  place: ReceivingSecretPlace,
): string | null => openSealedMail(secret, associatedDataFor(place));

export const openStoredSecret = (
  { id, sealed, key_id: keyId }: StoredSecret,
  place: Omit<ReceivingSecretPlace, "id">,
): string | null => openReceivingSecret({ keyId, sealed }, { ...place, id });
