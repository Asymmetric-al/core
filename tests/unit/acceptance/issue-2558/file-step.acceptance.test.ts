import { memoryWorld } from "../issue-2557/memory-world";
import { cellWorld } from "../issue-2559/harness";
import { describeDirectUpload } from "./direct-scenarios";
import { describeFileStep } from "./file-scenarios";
import { describeTogether } from "./together-scenarios";

describeFileStep("#2558 the File step", () => memoryWorld());

describeDirectUpload("#2558 a file goes straight to its store", () =>
  memoryWorld(),
);

describeTogether("#2558 the File step with add only", () => cellWorld());
