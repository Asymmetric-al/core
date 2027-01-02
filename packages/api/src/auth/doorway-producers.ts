import {
  addressChangeCurrentProducer,
  addressChangeNewProducer,
} from "./address-change";
import { accountClaimProducer } from "./doorway-account-claim";
import { invitationProducer } from "./doorway-invitation";
import { monthlyGiftProofProducer } from "./doorway-monthly-gift-proof";
import { recoveryProducer } from "./doorway-recovery";
import { registrationProducer } from "./doorway-registration";
import { LINK_KINDS } from "../identity/protected-links";

import type { DoorwayProducer } from "./doorway-page";
import type { LinkKind } from "../identity/protected-links";

type Producers = {
  readonly [Kind in LinkKind]: Kind extends "sign_in"
    ? null
    : DoorwayProducer<Kind>;
};

const PRODUCERS: Producers = {
  recovery: recoveryProducer,
  registration: registrationProducer,
  invitation: invitationProducer,
  address_change_current: addressChangeCurrentProducer,
  address_change_new: addressChangeNewProducer,
  account_claim: accountClaimProducer,
  monthly_gift_proof: monthlyGiftProofProducer,
  sign_in: null,
};

export function doorwayProducer(kind: string): DoorwayProducer | undefined {
  const known = LINK_KINDS.find((candidate) => candidate === kind);

  return known && (PRODUCERS[known] ?? undefined);
}
