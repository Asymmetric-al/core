import { restoreChildOptions } from "./unit-network-children.mjs";
import { installUnitNetwork } from "./unit-network.mjs";

const directory = process.env.CORE_UNIT_NETWORK;

if (!directory) {
  throw new Error("Missing unit network guard directory");
}

restoreChildOptions();

installUnitNetwork(directory);
