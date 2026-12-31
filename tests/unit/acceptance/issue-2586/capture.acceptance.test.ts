import { memoryWorld } from "../issue-2557/memory-world";
import { describeCapture } from "./capture-scenarios";
import { describeReviewCapture } from "./review-capture-scenarios";

describeCapture("#2586 an import keeps what it changed", () => memoryWorld());

describeReviewCapture(
  "#2586 what a reviewed row changed",
  () => memoryWorld(),
  async (world, batch, offered) => await world.reviewCommitted(batch, offered),
);
