import { describeImportJob } from "./job-scenarios";
import { memoryWorld } from "./memory-world";

describeImportJob("#2557 the import job", () => memoryWorld());
