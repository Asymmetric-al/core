import { execFile } from "node:child_process";

export function runInvitationConsumer(
  args: string[],
  env: NodeJS.ProcessEnv,
): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      "bun",
      [
        "--preload",
        "./tests/e2e/helpers/server-only.mjs",
        "tests/e2e/helpers/consume-member-invitation.ts",
        ...args,
      ],
      { env },
      (failure, stdout) => {
        if (failure) {
          reject(
            failure instanceof Error ? failure : new Error(failure.message),
          );
        } else {
          resolve(stdout.trim());
        }
      },
    );
  });
}
