import { memoryWorld } from "../issue-2557/memory-world";
import { cellWorld } from "../issue-2559/harness";
import { describeFileStep } from "./file-scenarios";
import { describeTogether } from "./together-scenarios";

describeFileStep("#2558 the File step", () => memoryWorld());

describeTogether("#2558 the File step with add only", () => cellWorld());
