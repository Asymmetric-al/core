import { BLOCKED } from "./answer";
import { BANK_CHANGED, BANK_REFUSED } from "./bank-answer";

export const BANK_ANSWERS = {
  refused: BANK_REFUSED,
  stale: BANK_CHANGED,
  blocked: {
    ...BLOCKED,
    setup_not_started: "Start accounting setup first.",
  },
};
