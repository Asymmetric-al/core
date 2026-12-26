import {
  addressChangeCurrentProducer,
  addressChangeNewProducer,
} from "./address-change";
import { accountClaimProducer } from "./doorway-account-claim";
import { invitationProducer } from "./doorway-invitation";
import { monthlyGiftProofProducer } from "./doorway-monthly-gift-proof";
import { recoveryProducer } from "./doorway-recovery";
import { registrationProducer } from "./doorway-registration";

import type { DoorwayProducer } from "./doorway-page";

const PRODUCERS: ReadonlyMap<string, DoorwayProducer> = new Map([
  [recoveryProducer.kind, recoveryProducer],
  [registrationProducer.kind, registrationProducer],
  [invitationProducer.kind, invitationProducer],
  [addressChangeCurrentProducer.kind, addressChangeCurrentProducer],
  [addressChangeNewProducer.kind, addressChangeNewProducer],
  [accountClaimProducer.kind, accountClaimProducer],
  [monthlyGiftProofProducer.kind, monthlyGiftProofProducer],
]);

export function doorwayProducer(kind: string): DoorwayProducer | undefined {
  return PRODUCERS.get(kind);
}
