import { memoryWorld } from "../issue-2557/memory-world";
import { describeSameFile } from "./same-file-scenarios";
import { describeMatching } from "./matching-scenarios";

describeMatching("#2569 matching and possible duplicates", () => memoryWorld());

describeSameFile("same file", () => memoryWorld());
