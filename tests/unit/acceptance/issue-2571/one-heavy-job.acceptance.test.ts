import { memoryWorld } from "../issue-2557/memory-world";
import { describeOneHeavyJob } from "./one-heavy-job-scenarios";

describeOneHeavyJob("#2571 one heavy job", () => memoryWorld());
