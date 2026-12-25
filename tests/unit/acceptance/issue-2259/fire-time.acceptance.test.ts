import { memoryWorld } from "../issue-2557/memory-world";
import { describeFireTime } from "./fire-time-scenarios";

describeFireTime("#2259 the assignment is proved again", () => memoryWorld());
