import { describeChunkLease } from "./chunk-scenarios";
import { memoryWorld } from "./memory-world";

describeChunkLease("in memory", memoryWorld);
