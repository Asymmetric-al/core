import { supportAddressRefusalDetails } from "@asym/api/admin/support-hub/address-setup-answers";
import type { SupportAddressRefusalDetails } from "@asym/api/admin/support-hub/address-setup-answers";
import { SETUP_REFUSALS } from "@asym/api/admin/support-hub/address-setup-words";
import type { SetupRefusal } from "@asym/api/admin/support-hub/address-setup-words";
import { z } from "zod";

import { RefusedWrite } from "@/features/mission-control/route-answer";

export interface AddressRefusal extends SupportAddressRefusalDetails {
  readonly name: SetupRefusal;
}

export const PASSWORD_FIRST =
  "Enter your password, then press the button again.";

const namedRefusal = z.object({ code: z.string() });

export const refusalCode = (cause: unknown): string | null =>
  cause instanceof RefusedWrite
    ? (namedRefusal.safeParse(cause.payload).data?.code ?? null)
    : null;

const USED_UP = new Set<string | null>(["ended", "key_reused"]);

export const isUsedUp = (cause: unknown) => USED_UP.has(refusalCode(cause));

export function refusedWords(cause: unknown): string | null {
  if (refusalCode(cause) === "FRESH_PROOF_REQUIRED") {
    return PASSWORD_FIRST;
  }

  return cause instanceof RefusedWrite ? cause.message : null;
}

const refusedSetup = z.object({
  code: z.string().startsWith("setup_"),
  details: supportAddressRefusalDetails,
});

const wrongAddress = z.object({
  details: z.object({
    fieldErrors: z.object({ publicAddress: z.array(z.string()).nonempty() }),
  }),
});

const isRefusal = (name: string): name is SetupRefusal =>
  Object.hasOwn(SETUP_REFUSALS, name);

export function readAddressRefusal(cause: unknown): AddressRefusal | null {
  const answer =
    cause instanceof RefusedWrite
      ? refusedSetup.safeParse(cause.payload)
      : null;

  const name = answer?.data?.code.slice("setup_".length) ?? "";

  return answer?.success && isRefusal(name)
    ? { ...answer.data.details, name }
    : null;
}

export function readWrongAddress(cause: unknown): string | null {
  const answer =
    cause instanceof RefusedWrite
      ? wrongAddress.safeParse(cause.payload)
      : null;

  return answer?.data?.details.fieldErrors.publicAddress[0] ?? null;
}
