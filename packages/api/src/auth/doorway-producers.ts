import { recoveryProducer } from "./doorway-recovery";

import type { DoorwayProducer } from "./doorway-page";

const PRODUCERS: ReadonlyMap<string, DoorwayProducer> = new Map([
  [recoveryProducer.kind, recoveryProducer],
]);

export function doorwayProducer(kind: string): DoorwayProducer | undefined {
  return PRODUCERS.get(kind);
}
