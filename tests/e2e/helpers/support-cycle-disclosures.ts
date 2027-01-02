import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";

import { expect } from "@playwright/test";
import { z } from "zod";

import type { AuthMailEnv } from "./auth-mail";
import { createPerson, deletePerson } from "./request-scope-reads";
import type { Person } from "./request-scope-reads";

const madeSchema = z.object({ tenant: z.uuid(), belowZero: z.uuid() });

interface DisclosingCycles extends z.infer<typeof madeSchema> {
  readonly finance: Person;
  readonly countTheOtherFund: () => Promise<void>;
}

export async function withDisclosingCycles(
  env: AuthMailEnv | null,
  run: (cycles: DisclosingCycles) => Promise<void>,
) {
  if (!env) {
    throw new Error("The support cycles need the local stack");
  }

  const program = spawn(
    "bun",
    ["--no-env-file", "tests/e2e/helpers/make-disclosing-cycles.ts"],
    { stdio: ["pipe", "pipe", "inherit"] },
  );

  const ended = once(program, "close");
  const answers = createInterface({ input: program.stdout });
  const lines = answers[Symbol.asyncIterator]();

  const answer = async () => {
    const line = await lines.next();

    if (line.done) {
      throw new Error("The program that makes the support cycles has ended");
    }

    return line.value;
  };

  let finance: Person | null = null;

  try {
    const made = madeSchema.parse(JSON.parse(await answer()));
    finance = await createPerson(
      env,
      "cycle-disclosures",
      [made.tenant, made.belowZero].map((tenantId) => ({
        role: "staff",
        tenantId,
        staffRole: "finance",
        admin: false,
      })),
    );
    await run({
      ...made,
      finance,
      countTheOtherFund: async () => {
        program.stdin.write("other\n");
        await answer();
      },
    });
  } finally {
    program.stdin.end();
    expect.soft(await ended).toEqual([0, null]);
    await deletePerson(env, finance);
  }
}
