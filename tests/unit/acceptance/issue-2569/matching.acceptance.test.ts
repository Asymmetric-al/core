import { memoryWorld } from "../issue-2557/memory-world";
import { describeMatching } from "./matching-scenarios";

describeMatching("#2569 matching and possible duplicates", () => memoryWorld());
