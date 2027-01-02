import { memoryWorld } from "../issue-2557/memory-world";
import { describeReimport } from "./reimport-scenarios";
import { describeRestoredWishes } from "./restored-wishes-scenarios";

describeReimport("#2598 the same file after an import reversal", () =>
  memoryWorld(),
);

describeRestoredWishes("#2598 what the rows of a restored person ask for", () =>
  memoryWorld(),
);
