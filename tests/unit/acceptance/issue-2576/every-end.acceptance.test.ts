import { memoryWorld } from "../issue-2557/memory-world";
import { describeEveryEnd } from "./every-end-scenarios";

describeEveryEnd("#2576 every import comes to an end", () => memoryWorld());
