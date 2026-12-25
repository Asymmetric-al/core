import { memoryWorld } from "../issue-2557/memory-world";
import { describeFileStep } from "./file-scenarios";

describeFileStep("#2558 the File step", () => memoryWorld());
