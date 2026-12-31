import { COMMANDS } from "./commands";
import type { Command } from "./commands";
import { COMMON, flagOf } from "./options";
import { EXIT_MEANINGS } from "./problem";

export const OWN_COMMANDS = [
  {
    use: "auth login --address <address> [--wait <seconds>]",
    means:
      "Connects to an organization. A person opens the page it names and allows it.",
  },
  { use: "auth status", means: "Shows the connections on this computer." },
  { use: "auth logout", means: "Ends a connection for good." },
  { use: "schema <command>", means: "Shows what a command takes and answers." },
  { use: "tools search [words]", means: "Finds commands by what they do." },
] as const;

const COLUMN = 36;

const line = (left: string, right: string) =>
  left.length > COLUMN - 3
    ? `  ${left}\n${" ".repeat(COLUMN)}${right}`
    : `  ${left}`.padEnd(COLUMN) + right;

const commonLines = Object.entries(COMMON).map(([name, { type, means }]) =>
  line(`--${name}${type === "string" ? " <text>" : ""}`, means),
);

export const generalHelp = () =>
  [
    "asym reads what an organization keeps in Asym, as an agent that a person allowed.",
    "It never asks a question. Answers are JSON on stdout, problems are JSON on stderr.",
    "",
    "Commands",
    ...COMMANDS.map(({ words, title }) => line(words.join(" "), title)),
    ...OWN_COMMANDS.map(({ use, means }) => line(use, means)),
    "",
    "Options",
    ...commonLines,
    "",
    "Exit codes",
    ...Object.entries(EXIT_MEANINGS).map(([code, means]) => line(code, means)),
  ].join("\n");

const KINDS = { string: "text", integer: "number", array: "a,b,c" } as const;

export const commandHelp = ({ words, title, description, input }: Command) =>
  [
    `asym ${words.join(" ")}`,
    `${title}. ${description}`,
    "",
    "Options",
    ...Object.entries(input.properties).map(([field, property]) =>
      line(
        `--${flagOf(field)} <${KINDS[property.type]}>`,
        `${property.description}${input.required?.includes(field) ? " You must give it." : ""}`,
      ),
    ),
    ...commonLines,
  ].join("\n");
