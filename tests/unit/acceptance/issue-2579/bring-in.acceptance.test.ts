import { memoryWorld } from "../issue-2557/memory-world";
import { describeBringIn } from "./bring-in-scenarios";

describeBringIn(
  "#2579 bringing in held rows through the review commands and worker",
  () => memoryWorld(),
  async (world, batch, offered) => await world.reviewCommitted(batch, offered),
);
