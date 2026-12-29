import { memoryWorld } from "../issue-2557/memory-world";
import { describeConfirm } from "./confirm-scenarios";

describeConfirm("#2571 Confirm", () => memoryWorld());
