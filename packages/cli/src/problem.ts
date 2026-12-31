export const EXIT = {
  done: 0,
  unexpected: 1,
  invalid: 2,
  signIn: 10,
  notAllowed: 12,
  needsApproval: 15,
  notFound: 20,
  conflict: 30,
  tryLater: 40,
} as const;

export type ExitCode = (typeof EXIT)[keyof typeof EXIT];

export const EXIT_MEANINGS: Readonly<Record<ExitCode, string>> = {
  [EXIT.done]: "It worked.",
  [EXIT.unexpected]: "Something nobody planned for went wrong.",
  [EXIT.invalid]: "The command or one of its options is wrong.",
  [EXIT.signIn]: "There is no connection, or it has ended. Connect again.",
  [EXIT.notAllowed]: "The agent or its person may not do this.",
  [EXIT.needsApproval]:
    "A person has to approve it first. No command needs this yet.",
  [EXIT.notFound]: "There is nothing with this name or at this address.",
  [EXIT.conflict]: "The data changed in between. Read it again.",
  [EXIT.tryLater]: "Asym is busy or can’t be reached. Try again later.",
};

interface Details {
  readonly code: string;
  readonly suggestion: string;
  readonly retryAfterSeconds?: number | undefined;
}

export class ProblemError extends Error {
  readonly exit: ExitCode;
  readonly details: Details;

  constructor(exit: ExitCode, message: string, details: Details) {
    super(message);
    this.name = "ProblemError";
    this.exit = exit;
    this.details = details;
  }

  toJSON() {
    return { error: { message: this.message, ...this.details } };
  }
}

export const loginCommand = (address: string) =>
  `asym auth login --address ${address}`;

export const notConnected = (address: string) =>
  new ProblemError(
    EXIT.signIn,
    `There is no working connection to ${address}.`,
    {
      code: "not_connected",
      suggestion: `Run \`${loginCommand(address)}\` and let a person allow it in the browser.`,
    },
  );

export const connectionReplaced = (address: string) =>
  new ProblemError(
    EXIT.signIn,
    `Someone signed in again at ${address} while this command was running.`,
    {
      code: "connection_replaced",
      suggestion:
        "Check which agent and books were allowed before running a new command.",
    },
  );

export const mayBeOpen = ({ exit, message, details }: ProblemError) =>
  new ProblemError(exit, message, {
    ...details,
    suggestion: `${details.suggestion} The connection that this command used may still be open. Ask the person who allowed it to disconnect it in Mission Control, under Agents.`,
  });

export const tryLater = (address: string, seconds = 5) =>
  new ProblemError(EXIT.tryLater, `${address} can’t answer now.`, {
    code: "unavailable",
    suggestion: `Run the same command again in ${seconds} seconds. If this goes on, check the address.`,
    retryAfterSeconds: seconds,
  });

export const folderNotUsable = (folder: string) =>
  new ProblemError(EXIT.unexpected, `asym can’t write to ${folder}.`, {
    code: "folder_not_usable",
    suggestion:
      "Let this user write there, or name another folder with ASYM_CONFIG_DIR.",
  });

export const lockNotUsable = (file: string) =>
  new ProblemError(EXIT.unexpected, `asym can’t use its lock file ${file}.`, {
    code: "lock_not_usable",
    suggestion:
      "Let this user read and write that file. If it is damaged or a link, delete it while no asym command runs.",
  });

export const notKept = (address: string, atCore: "ended" | "still_open") =>
  new ProblemError(
    EXIT.unexpected,
    atCore === "ended"
      ? `asym couldn’t keep the connection to ${address}, so it ended it.`
      : `asym couldn’t keep the connection to ${address}, and couldn’t end it either.`,
    {
      code: "not_kept",
      suggestion:
        atCore === "ended"
          ? `Make room in asym’s folder, then run \`${loginCommand(address)}\`.`
          : "Ask the person who allowed it to disconnect asym in Mission Control, under Agents.",
    },
  );

export const unexpectedAnswer = (address: string) =>
  new ProblemError(
    EXIT.unexpected,
    `${address} sent an answer that asym can’t read.`,
    {
      code: "unexpected_answer",
      suggestion: "Check the address, and update asym if it is right.",
    },
  );
