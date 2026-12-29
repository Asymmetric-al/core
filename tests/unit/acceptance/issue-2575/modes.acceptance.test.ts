import { memoryWorld } from "../issue-2557/memory-world";
import { describeModes } from "./mode-scenarios";

describeModes("#2575 each matched column is filled in or ignored", () =>
  memoryWorld(),
);
