import { memoryWorld } from "../issue-2557/memory-world";
import { describeAddOnly } from "./add-only-scenarios";
import { describeBound } from "./bound-scenarios";

describeAddOnly("#2568 a People import adds and never takes away", () =>
  memoryWorld(),
);

describeBound("#2568 everybody the import writes to is known again", () =>
  memoryWorld(),
);
