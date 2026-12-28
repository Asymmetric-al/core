import { vi } from "vitest";

import { isString } from "../../helpers/workflow-values";

export function captureConsole() {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const consoleCalls: string[] = [];

  const format = (args: unknown[]) =>
    args
      .map((arg) => {
        if (isString(arg)) {
          return arg;
        }

        return arg instanceof Error
          ? `${arg.message}\n${arg.stack ?? ""}`
          : JSON.stringify(arg);
      })
      .join(" ");

  const spies = [
    vi.spyOn(console, "log").mockImplementation((...args) => {
      stdout.push(format(args));
      consoleCalls.push(format(args));
    }),
    vi.spyOn(console, "info").mockImplementation((...args) => {
      stdout.push(format(args));
      consoleCalls.push(format(args));
    }),
    vi.spyOn(console, "error").mockImplementation((...args) => {
      stderr.push(format(args));
    }),
    vi.spyOn(console, "warn").mockImplementation((...args) => {
      stderr.push(format(args));
    }),
    vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
      stdout.push(String(chunk));

      return true;
    }),
    vi.spyOn(process.stderr, "write").mockImplementation((chunk) => {
      stderr.push(String(chunk));

      return true;
    }),
  ];

  return {
    stdout,
    stderr,
    consoleCalls,
    restore: () => {
      for (const spy of spies) {
        spy.mockRestore();
      }
    },
  };
}
