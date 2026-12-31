import { memoryWorld } from "../issue-2557/memory-world";
import { describeReimport } from "./reimport-scenarios";

describeReimport("#2598 the same file after an import reversal", () =>
  memoryWorld(),
);
