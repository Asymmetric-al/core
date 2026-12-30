import { memoryWorld } from "../issue-2557/memory-world";
import { describeRights } from "./rights-scenarios";

describeRights("#2560 the right to edit a field", () => memoryWorld());
