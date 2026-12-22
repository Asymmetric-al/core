import type { SpawnSyncOptions, SpawnSyncReturns } from "node:child_process";
import { spawnSync } from "node:child_process";

import { vi } from "vitest";

type CommandResult = Pick<SpawnSyncReturns<string>, "status"> &
  Partial<
    Pick<
      SpawnSyncReturns<string | Buffer | null>,
      "stdout" | "stderr" | "signal" | "error"
    >
  >;

export type CommandFixture = (
  command: string,
  args: string[],
  options: SpawnSyncOptions,
) => CommandResult;

function hasArguments(
  value: readonly string[] | SpawnSyncOptions,
): value is readonly string[] {
  return Array.isArray(value);
}

export function spawnFixture(respond: CommandFixture) {
  const launcher = { spawnSync };
  vi.spyOn(launcher, "spawnSync").mockImplementation(
    (
      command,
      argsOrOptions: readonly string[] | SpawnSyncOptions = [],
      options = {},
    ) => {
      const args = hasArguments(argsOrOptions) ? [...argsOrOptions] : [];
      const settings = hasArguments(argsOrOptions) ? options : argsOrOptions;

      const { stdout, stderr, ...result } = respond(command, args, settings);

      const encode = (text: string | Buffer | null = "") => {
        if (text === null) {
          return settings.encoding && settings.encoding !== "buffer"
            ? ""
            : Buffer.alloc(0);
        }

        if (Buffer.isBuffer(text)) {
          return settings.encoding && settings.encoding !== "buffer"
            ? text.toString(settings.encoding)
            : Buffer.from(text);
        }

        return settings.encoding && settings.encoding !== "buffer"
          ? text
          : Buffer.from(text);
      };

      const out = encode(stdout);
      const err = encode(stderr);

      return {
        pid: 1,
        output: [null, out, err],
        stdout: out,
        stderr: err,
        signal: null,
        ...result,
      };
    },
  );

  return launcher.spawnSync;
}
