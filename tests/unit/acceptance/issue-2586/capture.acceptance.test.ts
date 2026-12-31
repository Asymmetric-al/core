import { memoryWorld } from "../issue-2557/memory-world";
import { describeCapture } from "./capture-scenarios";

describeCapture("#2586 an import keeps what it changed", () => memoryWorld());
