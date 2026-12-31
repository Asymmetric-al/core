import { memoryWorld } from "../issue-2557/memory-world";
import { describeDrafts } from "./drafts-scenarios";

describeDrafts("#2566 two people on one draft", () => memoryWorld());
