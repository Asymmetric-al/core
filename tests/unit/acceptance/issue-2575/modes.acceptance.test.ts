import { memoryWorld } from "../issue-2557/memory-world";
import { describeClear } from "./clear-scenarios";
import { describeModes } from "./mode-scenarios";
import { describeReplace } from "./replace-scenarios";

describeModes("#2575 each matched column is filled in or ignored", () =>
  memoryWorld(),
);

describeReplace("#2575 a matched column replaces what is in Asym", () =>
  memoryWorld(),
);

describeClear("#2575 a column clears the values its field has in Asym", () =>
  memoryWorld(),
);
