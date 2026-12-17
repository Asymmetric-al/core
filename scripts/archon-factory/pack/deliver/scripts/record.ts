// Record: settle the round. One finish write releases the lease; a successor
// round is fired through the delivery binding keyed by assignment, round and
// the item's revision, so a retried record can never start two successors and
// a round that never claimed leaves a marker that re-arms the next dispatch.
// The decision and the writes live in record-logic.mjs.
import { openRound } from "../../.shared/round.mjs";
import { recordRound } from "./record-operation.ts";

await recordRound(openRound());
