import { EventEmitter } from "node:events";

export function processSignals() {
  // oxlint-disable-next-line unicorn/prefer-event-target -- AL-2728: Node process signals require on, off, emit and listenerCount.
  return new EventEmitter<{ SIGINT: []; SIGTERM: [] }>();
}
