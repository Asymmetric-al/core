import { recoveryProducer } from "./doorway-recovery";
import { registrationProducer } from "./doorway-registration";

import type { DoorwayProducer } from "./doorway-page";

const PRODUCERS: ReadonlyMap<string, DoorwayProducer> = new Map([
  [recoveryProducer.kind, recoveryProducer],
  [registrationProducer.kind, registrationProducer],
]);

export function doorwayProducer(kind: string): DoorwayProducer | undefined {
  return PRODUCERS.get(kind);
}
