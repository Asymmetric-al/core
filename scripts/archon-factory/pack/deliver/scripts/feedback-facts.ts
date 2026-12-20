import { openRound } from "../../.shared/round.mjs";
import { runFeedbackFacts } from "./feedback-facts-operation.ts";

export { MARKER } from "./feedback-facts-operation.ts";

await runFeedbackFacts(openRound());
