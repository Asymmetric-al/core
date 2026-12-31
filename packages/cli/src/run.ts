import { findCommand, searchCommands } from "./commands";
import type { Command } from "./commands";
import { callEndpoint } from "./endpoint";
import { commandHelp, generalHelp } from "./help";
import { endConnection, endpointOf } from "./oauth";
import {
  addressOf,
  argumentsOf,
  commonFlags,
  flagOf,
  invalid,
  readFlags,
} from "./options";
import type { Ports } from "./ports";
import {
  EXIT,
  ProblemError,
  connectionReplaced,
  notConnected,
} from "./problem";
import type { ExitCode } from "./problem";
import { signIn } from "./sign-in";
import { alone, forgetLogin, readConnection, savedAddresses } from "./store";

const USUAL_WAIT_SECONDS = 300;

const LONGEST_WAIT_SECONDS = 900;

const SEE_HELP = "Run `asym --help` to see every command.";

type Output = { readonly text: string } | { readonly json: object };

const isFlag = (word: string) => word.startsWith("-");

const asksForHelp = (flags: readonly string[]) =>
  flags.includes("--help") || flags.includes("-h");

const STEERING = /[\u007F-\u009F\u061C\u200E\u200F\u2028-\u202E\u2066-\u2069]/g;

const withoutSteering = (json: string) =>
  json.replaceAll(
    STEERING,
    (character) =>
      `\\u${(character.codePointAt(0) ?? 0).toString(16).padStart(4, "0")}`,
  );

function split(args: readonly string[]) {
  const first = args.findIndex(isFlag);
  const end = first === -1 ? args.length : first;

  return { words: args.slice(0, end), flags: args.slice(end) };
}

const summary = ({ words, title, description }: Command) => ({
  command: `asym ${words.join(" ")}`,
  title,
  description,
});

function describe(words: readonly string[]): Output {
  const command = findCommand(words);

  if (!command) {
    throw invalid(
      `There is no command \`${words.join(" ")}\`.`,
      "Run `asym tools search` to see every command.",
    );
  }

  return {
    json: {
      ...summary(command),
      readOnly: command.readOnly,
      options: Object.fromEntries(
        Object.keys(command.input.properties).map((field) => [
          field,
          `--${flagOf(field)}`,
        ]),
      ),
      input: command.input,
      answer: command.answer,
    },
  };
}

async function login(ports: Ports, flags: readonly string[]): Promise<Output> {
  const given = readFlags(
    flags,
    { address: "string", wait: "string", json: "boolean" },
    SEE_HELP,
  );

  const wait = Number(given.texts.get("wait") ?? USUAL_WAIT_SECONDS);

  if (!Number.isInteger(wait) || wait < 1 || wait > LONGEST_WAIT_SECONDS) {
    throw invalid(
      `--wait takes 1 to ${LONGEST_WAIT_SECONDS} seconds.`,
      SEE_HELP,
    );
  }

  return { json: await signIn(ports, await addressOf(ports, given), wait) };
}

async function logout(ports: Ports, flags: readonly string[]): Promise<Output> {
  const address = await addressOf(
    ports,
    readFlags(flags, { address: "string", json: "boolean" }, SEE_HELP),
  );

  return await alone(ports, address, async (stillAlone) => {
    const connection = await readConnection(ports, address);

    if (!connection) {
      throw notConnected(address);
    }

    await endConnection(ports, connection);

    if (await stillAlone(() => forgetLogin(ports, connection))) {
      throw connectionReplaced(address);
    }

    return { json: { address, connected: false } };
  });
}

async function status(ports: Ports, flags: readonly string[]): Promise<Output> {
  readFlags(flags, { json: "boolean" }, SEE_HELP);
  const addresses = await savedAddresses(ports);

  const connections = await Promise.all(
    addresses.map((address) => readConnection(ports, address)),
  );

  return {
    json: {
      connections: connections.flatMap((held) =>
        held ? [{ address: held.address, rights: held.rights }] : [],
      ),
    },
  };
}

const AUTH = new Map<string | undefined, typeof login>([
  ["login", login],
  ["logout", logout],
  ["status", status],
]);

async function runCommand(
  ports: Ports,
  command: Command,
  flags: readonly string[],
): Promise<Output> {
  const own = Object.fromEntries(
    Object.keys(command.input.properties).map((field) => [
      flagOf(field),
      "string" as const,
    ]),
  );

  const given = readFlags(
    flags,
    { ...commonFlags, ...own },
    `Run \`asym ${command.words.join(" ")} --help\`.`,
  );

  if (given.texts.has("idempotency-key")) {
    throw invalid(
      "This command changes nothing, so it takes no --idempotency-key.",
      "Leave --idempotency-key out. You can repeat this command safely.",
    );
  }

  const args = argumentsOf(command, given);
  const address = await addressOf(ports, given);

  return {
    json: given.on.has("dry-run")
      ? {
          dryRun: true,
          changes: [],
          request: {
            to: endpointOf(address),
            tool: command.tool,
            arguments: args,
          },
        }
      : await callEndpoint(ports, address, command, args),
  };
}

async function dispatch(
  ports: Ports,
  args: readonly string[],
): Promise<Output> {
  const { words, flags } = split(args);
  const [first, second, ...others] = words;
  const command = findCommand(words);

  if (command) {
    return asksForHelp(flags)
      ? { text: commandHelp(command) }
      : await runCommand(ports, command, flags);
  }

  if (args.length === 0 || asksForHelp(flags)) {
    return { text: generalHelp() };
  }

  if (first === undefined) {
    throw invalid("Name the command first, then its options.", SEE_HELP);
  }

  if (first === "schema") {
    readFlags(flags, { json: "boolean" }, SEE_HELP);

    return describe(words.slice(1));
  }

  if (first === "tools" && second === "search") {
    readFlags(flags, { json: "boolean" }, SEE_HELP);

    return { json: { commands: searchCommands(others).map(summary) } };
  }

  const auth =
    first === "auth" && others.length === 0 ? AUTH.get(second) : undefined;

  if (auth) {
    return await auth(ports, flags);
  }

  throw invalid(`There is no command \`${words.join(" ")}\`.`, SEE_HELP);
}

export async function run(
  args: readonly string[],
  ports: Ports,
): Promise<ExitCode> {
  try {
    const output = await dispatch(ports, args);

    ports.out(
      "text" in output
        ? output.text
        : withoutSteering(
            JSON.stringify(output.json, null, args.includes("--json") ? 0 : 2),
          ),
    );

    return EXIT.done;
  } catch (error) {
    const problem =
      error instanceof ProblemError
        ? error
        : new ProblemError(
            EXIT.unexpected,
            error instanceof Error ? error.message : "Something went wrong.",
            {
              code: "unexpected",
              suggestion:
                "Check that asym can write to its folder, then try again.",
            },
          );

    ports.err(withoutSteering(JSON.stringify(problem)));

    return problem.exit;
  }
}
