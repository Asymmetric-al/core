import { openRound } from "../../.shared/round.mjs";
import { runFeedbackFacts } from "./feedback-facts-operation.ts";

await runFeedbackFacts(openRound());
