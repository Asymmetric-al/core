import { z } from "zod";

import { factoryEnvironment } from "./factory-config";
import type { FactoryConfiguration } from "./factory-config";
import { runProcess } from "./process";
import type { ProcessRunner } from "./process";

export type StateDocument = {
  name: string;
  revision: number;
  value: unknown;
  lease: { runId: string; live: boolean } | null;
};

/** The read seam over Archon state documents in the control project. */
export interface StateReader {
  get: (name: string) => Promise<StateDocument>;
  list: (prefix: string) => Promise<StateDocument[]>;
}

export class StateUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "StateUnavailableError";
  }
}

const NAME = /^core\/[a-z0-9/_.:-]{1,200}$/;

/**
 * At most this many Archon CLI processes run at once across every request in
 * this server process, so a refresh never starts a burst of engine binaries.
 */
export const CLI_CONCURRENCY = 3;
let active = 0;
const waiting: (() => void)[] = [];

async function gated<T>(work: () => Promise<T>): Promise<T> {
  // A finishing process hands its slot straight to the next waiter, so the
  // limit holds even when new callers arrive in between.
  if (active >= CLI_CONCURRENCY) {
    await new Promise<void>((resolve) => {
      waiting.push(resolve);
    });
  } else {
    active += 1;
  }

  try {
    return await work();
  } finally {
    const resume = waiting.shift();

    if (resume) {
      resume();
    } else {
      active -= 1;
    }
  }
}

const leaseSchema = z
  .object({ runId: z.string(), live: z.unknown().optional() })
  .transform((lease) => ({ runId: lease.runId, live: lease.live !== false }))
  .nullable()
  .catch(null);

const stateDocumentSchema = z
  .object({
    name: z.string(),
    revision: z
      .number()
      .int()
      .min(0)
      .nullish()
      .transform((revision) => revision ?? 0),
    value: z.unknown().optional(),
    lease: leaseSchema,
  })
  .transform((raw): StateDocument => ({
    name: raw.name,
    revision: raw.revision,
    value: raw.value ?? null,
    lease: raw.lease,
  }));

const stateListSchema = z.object({ documents: z.array(z.unknown()) });

/**
 * Output bound of one `state list` read. The synthetic scale fixture (2,000
 * issues, 40 rounds each with long summaries, more history than the pack's
 * 12-entry limit) lists at about 25 MB; the bound keeps that readable while
 * still capping server memory.
 */
export const LIST_OUTPUT_LIMIT = 48_000_000;

/**
 * Reads state documents by spawning the pinned Archon CLI with an argv array:
 * `archon state get <name> --project <p>` and
 * `archon state list --prefix <p> --values --project <p>`.
 * Failures never include stderr or paths; the caller reports availability.
 */
export function cliStateReader(
  config: FactoryConfiguration,
  run: ProcessRunner = runProcess,
): StateReader {
  const invoke = async (args: string[], maxOutput: number) => {
    const result = await gated(() =>
      run([...config.archonCommand, ...args], {
        env: factoryEnvironment(config),
        cwd: config.cwd,
        timeoutMs: config.readTimeoutMs,
        maxOutput,
      }),
    );

    if (result.timedOut) {
      throw new StateUnavailableError("Factory state read timed out");
    }

    if (result.overflow) {
      throw new StateUnavailableError(
        "Factory state read exceeded the Console output limit",
      );
    }

    if (result.code === null) {
      throw new StateUnavailableError("The Archon CLI could not be started");
    }

    if (result.code !== 0) {
      throw new StateUnavailableError(
        `Factory state read failed (Archon CLI exit ${result.code})`,
      );
    }

    try {
      return JSON.parse(result.stdout) as unknown;
    } catch {
      throw new StateUnavailableError(
        "Factory state read returned malformed JSON",
      );
    }
  };

  return {
    async get(name) {
      if (!NAME.test(name) || name.includes("..")) {
        throw new StateUnavailableError("Invalid state document name");
      }

      const document = stateDocumentSchema.safeParse(
        await invoke(
          ["state", "get", name, "--project", config.project],
          2_000_000,
        ),
      );

      if (!document.success || document.data.name !== name) {
        throw new StateUnavailableError(
          "Archon returned another state document",
        );
      }

      return document.data;
    },
    async list(prefix) {
      if (!NAME.test(prefix) || prefix.includes("..")) {
        throw new StateUnavailableError("Invalid state document prefix");
      }

      const raw = await invoke(
        [
          "state",
          "list",
          "--prefix",
          prefix,
          "--values",
          "--project",
          config.project,
        ],
        LIST_OUTPUT_LIMIT,
      );

      const listed = stateListSchema.safeParse(raw);

      if (!listed.success) {
        throw new StateUnavailableError(
          "Archon returned a malformed state list",
        );
      }

      const documents: StateDocument[] = [];

      for (const entry of listed.data.documents) {
        const document = stateDocumentSchema.safeParse(entry);

        if (!document.success || !document.data.name.startsWith(prefix)) {
          throw new StateUnavailableError(
            "Archon listed a document outside the prefix",
          );
        }

        documents.push(document.data);
      }

      return documents;
    },
  };
}
