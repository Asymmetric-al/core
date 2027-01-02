import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";

import { invokedDirectly } from "../lib/invoked-directly.mjs";
import { CODES, JOBS, ROLES } from "./operational-alerts/catalog.mts";
import type { Findings } from "./operational-alerts/catalog.mts";
import { openChannel } from "./operational-alerts/channel.mts";
import { collect, settledFor } from "./operational-alerts/collect.mts";
import type { Connect } from "./operational-alerts/collect.mts";
import { databaseUrl, readConfig } from "./operational-alerts/config.mts";
import type { AlertConfig } from "./operational-alerts/config.mts";
import {
  DATABASE_CHECKS,
  connectAlertDatabase,
} from "./operational-alerts/database.mts";
import {
  contactFinding,
  decide,
  incidentLines,
  reachesSomebody,
  render,
} from "./operational-alerts/decide.mts";
import {
  dropSupersededMail,
  newMessage,
  readDeliveries,
  sendWaiting,
} from "./operational-alerts/deliver.mts";
import {
  addressDigest,
  readState,
  recordJob,
  withLock,
  writeState,
} from "./operational-alerts/state.mts";
import type { State } from "./operational-alerts/state.mts";
import { assertNoOutsideProxy } from "./stored-file-copy/store.mts";

const USAGE = `Usage: node scripts/ops/operational-alerts.mts <command> --config FILE [options]

check    [--apply]               look for problems; with --apply tell both people
confirm                          send both people a test and wait for its delivery
status   --max-age-minutes N     has check --apply run lately, and told somebody?
list     --check NAME            the records behind a problem, at most 50
record   --job NAME --result R   the result of a scheduled job; success, or anything else

Every address must be on this machine. Without --apply, check sends and saves nothing.
check ends with 0 when all is well, 1 when a problem is open and mail reaches at
least one person, and 2 when an alert is unsent or no person is known to get mail.
Every other failure ends with 2.`;

const PROBLEM = 1;
const NOT_TOLD = 2;
const MINUTE = 60_000;
const CONFIRM_TRIES = 12;
const CONFIRM_PAUSE = 5000;

const text = { type: "string" } as const;

const COMMANDS = {
  check: { apply: { type: "boolean" } },
  confirm: {},
  status: { "max-age-minutes": text },
  list: { check: text },
  record: { job: text, result: text },
} as const;

const isCommand = (value: string | undefined): value is keyof typeof COMMANDS =>
  value !== undefined && Object.hasOwn(COMMANDS, value);

function readOptions(argv: string[]) {
  const [command, ...args] = argv;

  if (!isCommand(command)) {
    throw new Error(USAGE);
  }

  const { tokens } = parseArgs({
    args,
    strict: true,
    tokens: true,
    options: { config: text, ...COMMANDS[command] },
  });

  const given = new Map<string, string | undefined>();

  for (const token of tokens) {
    if (token.kind === "option") {
      if (given.has(token.name)) {
        throw new Error(`--${token.name} is given more than once.`);
      }

      given.set(token.name, token.value);
    }
  }

  const required = (name: string) => {
    const value = given.get(name);

    if (!value) {
      throw new Error(`--${name} is missing.\n\n${USAGE}`);
    }

    return value;
  };

  const oneOf = <T extends string>(name: string, known: readonly T[]) => {
    const value = known.find((one) => one === required(name));

    if (value === undefined) {
      throw new Error(`--${name} must be one of: ${known.join(", ")}.`);
    }

    return value;
  };

  return { command, apply: given.has("apply"), required, oneOf };
}

interface Tools {
  env: NodeJS.ProcessEnv;
  log: (text: string) => void;
  now: () => Date;
  pause: (ms: number) => Promise<void>;
  clock: () => number;
  connect: Connect;
}

const recipientsOf = (config: AlertConfig) => ({
  responsible: config.responsible.email,
  backup: config.backup.email,
});

const addressesOf = (config: AlertConfig) => ({
  responsible: addressDigest(config.responsible.email),
  backup: addressDigest(config.backup.email),
});

function report(
  incidents: State["incidents"],
  findings: Findings,
  outcome: string,
) {
  const open = CODES.flatMap((code) => {
    const incident = incidents[code];

    if (!incident) {
      return [];
    }

    const [title = "", ...rest] = incidentLines(code, incident);

    return [
      `- ${title}${incident.clearOnce ? ", clear in this run" : ""}`,
      ...rest,
    ];
  });

  const unwatched = CODES.filter((code) => findings.get(code)?.state === "off");

  return [
    "# Operations alerts",
    ...(open.length > 0 ? open : ["No problem is open."]),
    ...(unwatched.length > 0 ? [`Not watched: ${unwatched.join(", ")}`] : []),
    outcome,
  ].join("\n");
}

async function check(config: AlertConfig, apply: boolean, tools: Tools) {
  const directory = config.stateDirectory;
  const addresses = addressesOf(config);
  const channel = openChannel(config, tools.env);
  const state = await readState(directory, config.environment);
  const now = tools.now();

  if (apply) {
    await readDeliveries(state, channel, addresses, now, {
      clock: tools.clock,
    });
    await writeState(directory, state);
  }

  const findings = await collect(config, { ...tools, now });

  for (const role of ROLES) {
    findings.set(
      `alerts_to_${role}`,
      contactFinding(state, role, addresses[role], now),
    );
  }

  dropSupersededMail(state, findings);

  const { incidents, recoveries, notices } = decide(state, findings, {
    addresses,
    now,
    remindAfterHours: config.remindAfterHours,
  });

  const problems = Object.keys(incidents).length > 0 ? PROBLEM : 0;

  if (!apply) {
    const due = ROLES.map((role) => `${role} ${notices[role].length}`);
    tools.log(
      report(
        incidents,
        findings,
        `Nothing was sent or saved. Due to be told: ${due.join(", ")}.`,
      ),
    );

    return problems;
  }

  state.incidents = incidents;
  state.recoveries = recoveries;

  for (const role of ROLES) {
    if (notices[role].length > 0) {
      state.messages.push(
        newMessage(
          role,
          addresses[role],
          render(config.environment, role, notices[role], now),
          now,
        ),
      );
    }
  }

  const save = () => writeState(directory, state);
  await save();

  const sent = await sendWaiting(state, channel, recipientsOf(config), save);
  const told = sent && reachesSomebody(state, addresses, now);
  const exitCode = told ? problems : NOT_TOLD;
  state.lastRun = { at: tools.now().toISOString(), exitCode };
  await save();
  tools.log(
    report(
      incidents,
      findings,
      told
        ? "Every alert that was due is sent, and mail reaches at least one person."
        : "AN ALERT IS UNSENT, OR NOBODY IS KNOWN TO GET MAIL. Open problems are kept and told again. Tell both people yourself.",
    ),
  );

  return exitCode;
}

async function confirm(config: AlertConfig, tools: Tools) {
  const addresses = addressesOf(config);
  const channel = openChannel(config, tools.env);
  const state = await readState(config.stateDirectory, config.environment);
  const save = () => writeState(config.stateDirectory, state);

  const tests = ROLES.map((role) =>
    newMessage(
      role,
      addresses[role],
      {
        subject: `[Core ${config.environment}] Test of the operations alerts`,
        text: `This is a test. Nothing is wrong. You are the ${role} person for Core's operations alerts. Answer whoever asked you to expect it.`,
        codes: [],
      },
      tools.now(),
    ),
  );

  state.messages.push(...tests);
  await save();
  await sendWaiting(
    { ...state, messages: tests },
    channel,
    recipientsOf(config),
    save,
  );

  const outcomes: Awaited<ReturnType<typeof readDeliveries>> = new Map();

  for (let tries = 0; ; tries += 1) {
    const read = await readDeliveries(state, channel, addresses, tools.now(), {
      clock: tools.clock,
    });

    await save();

    for (const [id, outcome] of read) {
      outcomes.set(id, outcome);
    }

    if (tests.every(({ id }) => outcomes.has(id)) || tries === CONFIRM_TRIES) {
      break;
    }

    await tools.pause(CONFIRM_PAUSE);
  }

  const answers = tests.map(({ id, role }) => ({
    role,
    delivered: outcomes.get(id) === "delivered",
  }));

  tools.log(
    [
      "# Test of the operations alerts",
      ...answers.map(
        ({ role, delivered }) =>
          `${role}: ${delivered ? "delivered" : "not confirmed"}`,
      ),
      "Ask both people whether they have read it.",
    ].join("\n"),
  );

  return answers.every(({ delivered }) => delivered) ? 0 : NOT_TOLD;
}

async function status(config: AlertConfig, maxAge: number, tools: Tools) {
  let state: State;

  try {
    state = await readState(config.stateDirectory, config.environment);
  } catch {
    tools.log("The state of the alerts can't be read.");

    return NOT_TOLD;
  }

  const { lastRun } = state;
  const age = lastRun ? tools.now().getTime() - Date.parse(lastRun.at) : null;
  const fresh = age !== null && age >= -MINUTE && age <= maxAge * MINUTE;
  const healthy = fresh && lastRun?.exitCode !== NOT_TOLD;
  tools.log(
    `Last run: ${lastRun?.at ?? "never"}. ${healthy ? "The alerts work." : "THE ALERTS DO NOT WORK."}`,
  );

  return healthy ? 0 : NOT_TOLD;
}

async function list(
  config: AlertConfig,
  name: (typeof DATABASE_CHECKS)[number],
  tools: Tools,
) {
  const database = await tools.connect(databaseUrl(config, tools.env));

  try {
    const records = await database.records(name, settledFor(config, name));
    tools.log(
      [
        `# ${name}: ${records.length}`,
        ...records.map(
          ({ organization, record, since }) =>
            `- organization ${organization ?? "none"}, record ${record}, since ${since?.toISOString() ?? "unknown"}`,
        ),
      ].join("\n"),
    );

    return records.length > 0 ? PROBLEM : 0;
  } finally {
    await database.close().catch(() => undefined);
  }
}

function readMinutes(value: string) {
  if (!/^[1-9]\d{0,5}$/.test(value)) {
    throw new Error("--max-age-minutes must be a whole number, at least 1.");
  }

  return Number(value);
}

export async function runCli(
  argv: string[],
  {
    env = process.env,
    log = console.log,
    now = () => new Date(),
    pause = async (ms) => {
      await sleep(ms);
    },
    clock = () => performance.now(),
    connect = connectAlertDatabase,
  }: Partial<Tools> = {},
) {
  const { command, apply, required, oneOf } = readOptions(argv);
  const tools = { env, log, now, pause, clock, connect };
  const file = required("config");

  if (command === "record") {
    const job = oneOf("job", JOBS);
    const succeeded = required("result") === "success";
    const { stateDirectory } = await readConfig(file);
    await recordJob(stateDirectory, job, succeeded, now());
    log(`${job}: ${succeeded ? "success" : "failure"} recorded.`);

    return 0;
  }

  if (command === "status") {
    const maxAge = readMinutes(required("max-age-minutes"));

    return await status(await readConfig(file), maxAge, tools);
  }

  if (command === "list") {
    const name = oneOf("check", DATABASE_CHECKS);

    return await list(await readConfig(file), name, tools);
  }

  const config = await readConfig(file);
  assertNoOutsideProxy(env);

  if (command === "check" && !apply) {
    return await check(config, false, tools);
  }

  return await withLock(config.stateDirectory, () =>
    command === "check" ? check(config, true, tools) : confirm(config, tools),
  );
}

if (invokedDirectly(import.meta.url)) {
  try {
    process.exitCode = await runCli(process.argv.slice(2));
  } catch (error) {
    console.error(
      `operational-alerts: ${error instanceof Error ? error.message : String(error)}`,
    );
    process.exitCode = NOT_TOLD;
  }
}
