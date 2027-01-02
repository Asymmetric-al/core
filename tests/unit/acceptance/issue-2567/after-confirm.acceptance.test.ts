import { memoryWorld } from "../issue-2557/memory-world";
import { describeRowsAfterConfirm } from "./after-confirm-scenarios";

describeRowsAfterConfirm("#2567 the rows that did not come in", () =>
  memoryWorld(),
);
