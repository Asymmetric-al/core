import { memoryWorld } from "../issue-2557/memory-world";
import { cellWorld } from "../issue-2559/harness";
import { longWorkbook } from "../issue-2564/harness";
import { describeDirectUpload } from "./direct-scenarios";
import { describeFileStep } from "./file-scenarios";
import { describeFileStatus } from "./status-scenarios";
import { describeTogether } from "./together-scenarios";

describeFileStep("#2558 the File step", () => memoryWorld(), longWorkbook());

describeFileStatus("#2558 the status of a file", () => memoryWorld(), {
  lists: false,
});

describeDirectUpload("#2558 a file goes straight to its store", () =>
  memoryWorld(),
);

describeTogether("#2558 the File step with add only", () => cellWorld());
