import { memoryWorld } from "../issue-2557/memory-world";
import { describeRename } from "./rename-scenarios";

describeRename("#2580 a new name for an import", () => memoryWorld());
