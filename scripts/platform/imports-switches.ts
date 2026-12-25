import { parseArgs } from "node:util";

import type { RpcClient } from "@asym/database/types";
import { z } from "zod";

import {
  changeSwitch,
  readSwitchesAsOperator,
  recordGateEvidence,
  setImportReversalEverywhere,
} from "../../packages/api/src/admin/imports-migration/activation-operations";
import type {
  ActivationActor,
  ChangeResult,
  EvidenceResult,
  Refused,
} from "../../packages/api/src/admin/imports-migration/activation-operations";
import {
  ACTIVATION_REGISTRY,
  IMPORT_REVERSAL,
} from "../../packages/api/src/admin/imports-migration/activation-registry";
import {
  changeImportsSweep,
  readImportsSweep,
} from "../../packages/api/src/admin/imports-migration/retention-operations";
import type {
  SweepChanged,
  SweepRefused,
} from "../../packages/api/src/admin/imports-migration/retention-operations";
import { OUTCOMES } from "../../packages/api/src/admin/imports-migration/outcome-codes";
import { createDatabaseClient } from "../lib/database-client.mts";
import { invokedDirectly } from "../lib/invoked-directly.mjs";

const USAGE = `Usage: bun scripts/platform/imports-switches.ts <command> --project-ref <ref|local>
  status   --tenant <id>
  gates    --target <target>
  on|off   --target <target> --tenant <id> --revision <n>
  on|off   --target import_reversal --everywhere --revision <n>
  evidence --target <target> --gate <gate> --reference <ref> [--tenant <id>]
  sweep status
  sweep pause|resume                          --reason <ticket> --revision <n>
  sweep report-only|deleting --target <class> --reason <ticket> --revision <n>`;

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

const environmentSchema = z.object({
  IMPORTS_SWITCHES_SUPABASE_URL: z.url({ protocol: /^https?$/ }),
  IMPORTS_SWITCHES_PUBLISHABLE_KEY: z.string().min(1),
  IMPORTS_SWITCHES_OPERATOR_TOKEN: z.string().min(1),
});

const target = z.string().min(1);
const tenant = z.guid();

const revision = z
  .string()
  .regex(/^\d{1,9}$/)
  .transform(Number);

const projectRef = z.string().regex(/^[a-z0-9]{1,64}$/);
const change = z.enum(["on", "off"]);

const commandSchema = z.union([
  z.strictObject({ command: z.literal("gates"), target }),
  z.strictObject({ command: z.literal("status"), projectRef, tenant }),
  z.strictObject({ command: change, projectRef, target, tenant, revision }),
  z.strictObject({
    command: change,
    projectRef,
    target: z.literal(IMPORT_REVERSAL),
    everywhere: z.literal(true),
    revision,
  }),
  z.strictObject({
    command: z.literal("evidence"),
    projectRef,
    target,
    gate: z.string().min(1),
    reference: z.string().min(1),
    tenant: tenant.optional(),
  }),
]);

const reason = z.string().min(1);

const sweepSchema = z.union([
  z.strictObject({ command: z.literal("sweep status"), projectRef }),
  z.strictObject({
    command: z.enum(["sweep pause", "sweep resume"]),
    projectRef,
    reason,
    revision,
  }),
  z.strictObject({
    command: z.enum(["sweep report-only", "sweep deleting"]),
    projectRef,
    target,
    reason,
    revision,
  }),
]);

const SWEEP_STATES = {
  "sweep pause": "paused",
  "sweep resume": "running",
  "sweep report-only": "report_only",
  "sweep deleting": "deleting",
} as const;

type SweepCommand = z.output<typeof sweepSchema>;

type Command = z.output<typeof commandSchema>;

function readCommand(
  argv: readonly string[],
): Command | SweepCommand | undefined {
  try {
    const { values, positionals } = parseArgs({
      args: [...argv],
      allowPositionals: true,
      options: {
        "project-ref": { type: "string" },
        tenant: { type: "string" },
        target: { type: "string" },
        gate: { type: "string" },
        reference: { type: "string" },
        reason: { type: "string" },
        revision: { type: "string" },
        everywhere: { type: "boolean" },
      },
    });

    const { "project-ref": ref, ...rest } = values;
    const input = { ...rest, command: positionals.join(" ") };

    return z
      .union([commandSchema, sweepSchema])
      .safeParse(ref === undefined ? input : { ...input, projectRef: ref })
      .data;
  } catch {
    return undefined;
  }
}

function namesProject(address: string, ref: string): boolean {
  const { hostname, protocol } = new URL(address);

  return ref === "local"
    ? LOOPBACK.has(hostname)
    : protocol === "https:" && hostname === `${ref}.supabase.co`;
}

const withReason = (refused: Refused | SweepRefused) => ({
  ...refused,
  reason: OUTCOMES[refused.code].reason,
});

const shown = (result: ChangeResult | EvidenceResult | SweepChanged) =>
  result.outcome === "refused" ? withReason(result) : result;

const isSweep = (command: Command | SweepCommand): command is SweepCommand =>
  command.command.startsWith("sweep ");

async function runSweep(
  client: RpcClient,
  command: SweepCommand,
): Promise<{ readonly refused: boolean; readonly line: string }> {
  if (command.command === "sweep status") {
    const read = await readImportsSweep(client);

    return read.outcome === "read"
      ? { refused: false, line: JSON.stringify(read.settings) }
      : { refused: true, line: JSON.stringify(withReason(read)) };
  }

  const result = await changeImportsSweep(client, {
    target: "target" in command ? command.target : "sweep",
    state: SWEEP_STATES[command.command],
    reason: command.reason,
    expectedRevision: command.revision,
  });

  return {
    refused: result.outcome === "refused",
    line: JSON.stringify(shown(result)),
  };
}

async function act(
  actor: ActivationActor,
  command: Exclude<Command, { command: "gates" | "status" }>,
): Promise<ChangeResult | EvidenceResult> {
  if (command.command === "evidence") {
    const evidence = {
      target: command.target,
      gateId: command.gate,
      reference: command.reference,
    };

    return await recordGateEvidence(
      actor,
      command.tenant === undefined
        ? evidence
        : { ...evidence, tenantId: command.tenant },
    );
  }

  const next = {
    on: command.command === "on",
    expectedRevision: command.revision,
  };

  return await ("everywhere" in command
    ? setImportReversalEverywhere(actor, next)
    : changeSwitch(actor, {
        ...next,
        tenantId: command.tenant,
        target: command.target,
      }));
}

export async function runImportsSwitches({
  argv,
  environment,
  write,
  transport = fetch,
}: {
  argv: readonly string[];
  environment: Readonly<Record<string, string | undefined>>;
  write: (line: string) => void;
  transport?: typeof fetch;
}): Promise<number> {
  const command = readCommand(argv);

  if (command === undefined) {
    write(USAGE);

    return 1;
  }

  if (command.command === "gates") {
    const rule = ACTIVATION_REGISTRY.targets.get(command.target);

    if (rule === undefined) {
      write(
        `Unknown target. Known: ${[...ACTIVATION_REGISTRY.targets.keys()].join(", ")}`,
      );

      return 1;
    }

    write(JSON.stringify(rule));

    return 0;
  }

  const settings = environmentSchema.safeParse(environment).data;

  if (settings === undefined) {
    write(
      `Stopped before any call: set ${Object.keys(environmentSchema.shape).join(", ")}.`,
    );

    return 1;
  }

  if (
    !namesProject(settings.IMPORTS_SWITCHES_SUPABASE_URL, command.projectRef)
  ) {
    write("Stopped before any call: the address is not the named project's.");

    return 1;
  }

  const client = createDatabaseClient(
    settings.IMPORTS_SWITCHES_SUPABASE_URL,
    settings.IMPORTS_SWITCHES_PUBLISHABLE_KEY,
    {
      auth: { persistSession: false, autoRefreshToken: false },
      global: {
        fetch: transport,
        headers: {
          Authorization: `Bearer ${settings.IMPORTS_SWITCHES_OPERATOR_TOKEN}`,
        },
      },
    },
  );

  if (isSweep(command)) {
    const { refused, line } = await runSweep(client, command);
    write(line);

    return refused ? 1 : 0;
  }

  if (command.command === "status") {
    const read = await readSwitchesAsOperator(client, command.tenant);

    write(
      JSON.stringify(read.outcome === "read" ? read.states : withReason(read)),
    );

    return read.outcome === "read" ? 0 : 1;
  }

  const result = await act({ kind: "operator", client }, command);
  write(JSON.stringify(shown(result)));

  return result.outcome === "refused" ? 1 : 0;
}

if (invokedDirectly(import.meta.url)) {
  process.exitCode = await runImportsSwitches({
    argv: process.argv.slice(2),
    environment: process.env,
    write: (line) => {
      process.stdout.write(`${line}\n`);
    },
  });
}
