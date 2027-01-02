import { memoryWorld } from "../issue-2557/memory-world";
import { describeAddedWishes } from "./added-wishes-scenarios";
import { describeOnePerson } from "./one-person-scenarios";
import { describeReimport } from "./reimport-scenarios";
import { describeRestoredWishes } from "./restored-wishes-scenarios";

describeReimport("#2598 the same file after an import reversal", () =>
  memoryWorld(),
);

describeRestoredWishes("#2598 what the rows of a restored person ask for", () =>
  memoryWorld(),
);

describeAddedWishes(
  "#2598 a new person with more than one row in the file",
  () => memoryWorld(),
);

describeOnePerson("#2598 the rows that stand for one new person", () =>
  memoryWorld(),
);
