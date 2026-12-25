import { memoryWorld } from "../issue-2557/memory-world";
import { describeAddOnly } from "./add-only-scenarios";

describeAddOnly("#2568 a People import adds and never takes away", () =>
  memoryWorld(),
);
