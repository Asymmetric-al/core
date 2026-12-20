import { input, openRound } from "../../.shared/round.mjs";
import { runReadiness } from "./readiness-operation.ts";

await runReadiness(openRound(), input("dispose"));
