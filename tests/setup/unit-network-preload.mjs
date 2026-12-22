import {
  restoreChildOptions,
  workerDirectory,
} from "./unit-network-children.mjs";
import { installUnitNetwork } from "./unit-network.mjs";

const worker = globalThis.Bun ? undefined : workerDirectory();
const directory = worker ?? process.env.CORE_UNIT_NETWORK;

if (!directory) {
  throw new Error("Missing unit network guard directory");
}

if (!worker) {
  restoreChildOptions();
}

installUnitNetwork(directory);
