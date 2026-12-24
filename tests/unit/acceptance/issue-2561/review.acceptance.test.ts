import { memoryWorld } from "../issue-2557/memory-world";
import { describeReview } from "./review-scenarios";

describeReview("#2561 the review plan", () => memoryWorld(), { files: 40 });
