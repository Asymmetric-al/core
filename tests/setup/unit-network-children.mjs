import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";

const preload = path
  .join(import.meta.dirname, "unit-network-preload.mjs")
  .replaceAll("\\", "/");

export const nodeOption = `--import=${pathToFileURL(preload).href}`;
const bunOption = JSON.stringify(`--preload=${preload}`);

function prepend(option, options) {
  return options ? `${option} ${options}` : option;
}

function childEnvironment(directory, env = process.env) {
  return {
    ...env,
    CORE_UNIT_NETWORK: directory,
    NODE_OPTIONS: prepend(nodeOption, env.NODE_OPTIONS),
    BUN_OPTIONS: prepend(bunOption, env.BUN_OPTIONS),
  };
}

export function restoreChildOptions() {
  for (const [name, option] of [
    ["NODE_OPTIONS", nodeOption],
    ["BUN_OPTIONS", bunOption],
  ]) {
    const options = process.env[name];

    if (options === option) {
      Reflect.deleteProperty(process.env, name);
    } else if (options?.startsWith(`${option} `)) {
      process.env[name] = options.slice(option.length + 1);
    }
  }
}

function guardLaunch(original, state) {
  return function launch(...args) {
    const index = Array.isArray(args[1]) ? 2 : 1;
    const options = args[index];

    if (typeof options === "function") {
      args.splice(index, 0, {});
    }

    args[index] = {
      ...args[index],
      env: childEnvironment(state.directory, args[index]?.env),
    };

    return original.call(this, ...args);
  };
}

export function guardChildren(state) {
  for (const name of [
    "spawn",
    "spawnSync",
    "exec",
    "execSync",
    "execFile",
    "execFileSync",
    "fork",
  ]) {
    const original = childProcess[name];
    const launch = guardLaunch(original, state);
    const asyncLaunch = original[promisify.custom];

    if (asyncLaunch) {
      launch[promisify.custom] = guardLaunch(asyncLaunch, state);
    }

    childProcess[name] = launch;
  }

  syncBuiltinESMExports();

  if (globalThis.Bun) {
    for (const name of ["spawn", "spawnSync"]) {
      const original = globalThis.Bun[name];
      globalThis.Bun[name] = function launch(...args) {
        const index = Array.isArray(args[0]) ? 1 : 0;
        args[index] = {
          ...args[index],
          env: childEnvironment(state.directory, args[index]?.env),
        };

        return original.call(this, ...args);
      };
    }
  }
}
