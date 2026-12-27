import { memoryWorld } from "../issue-2557/memory-world";
import { describeHeldRows } from "./held-scenarios";

describeHeldRows("#2570 rows held for review", () => memoryWorld());
