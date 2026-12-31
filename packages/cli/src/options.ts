import { domainToASCII } from "node:url";
import { parseArgs } from "node:util";

import { z } from "zod";

import { PUBLISHED } from "./commands";
import type { Command } from "./commands";
import type { Arguments } from "./endpoint";
import type { Ports } from "./ports";
import { EXIT, ProblemError, loginCommand } from "./problem";
import { savedAddresses } from "./store";

const HOST =
  /^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])$/;

export const COMMON = {
  address: {
    type: "string",
    means:
      "The address copied from Settings or the organization’s host, such as give.example.org. ASYM_ADDRESS sets it too. You can leave it out while asym has one connection.",
  },
  json: { type: "boolean", means: "Answer on one line." },
  help: { type: "boolean", means: "Show this text." },
  "dry-run": {
    type: "boolean",
    means: "Check the options and show what would be sent. Send nothing.",
  },
  "idempotency-key": {
    type: "string",
    means:
      "For commands that change something, so that a repeated one counts once. No command does yet.",
  },
} as const;

interface Given {
  readonly texts: ReadonlyMap<string, string>;
  readonly on: ReadonlySet<string>;
}

type Property = Command["input"]["properties"][string];

export const flagOf = (field: string) =>
  field.replaceAll(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);

export const invalid = (message: string, suggestion: string) =>
  new ProblemError(EXIT.invalid, message, {
    code: "invalid_input",
    suggestion,
  });

export function readFlags(
  args: readonly string[],
  names: Readonly<Record<string, "string" | "boolean">>,
  suggestion: string,
): Given {
  try {
    const { values } = parseArgs({
      args: [...args],
      options: Object.fromEntries(
        Object.entries(names).map(([name, type]) => [name, { type }]),
      ),
      allowPositionals: false,
    });

    const given = Object.entries(values);

    return {
      texts: new Map(
        given
          .filter(([name]) => names[name] === "string")
          .map(([name, value]) => [name, String(value)]),
      ),
      on: new Set(
        given.filter(([, value]) => value === true).map(([name]) => name),
      ),
    };
  } catch (error) {
    throw invalid(
      error instanceof Error
        ? (error.message.split(". ", 1)[0] ?? "Unknown option")
        : "Unknown option",
      suggestion,
    );
  }
}

export const commonFlags = Object.fromEntries(
  Object.entries(COMMON).map(([name, { type }]) => [name, type]),
);

function valueOf(text: string, { type }: Property) {
  switch (type) {
    case "integer": {
      return /^-?\d+$/.test(text) ? Number(text) : text;
    }

    case "array": {
      return text.split(",").map((part) => part.trim());
    }

    case "string": {
      return text;
    }

    default: {
      return type satisfies never;
    }
  }
}

export function argumentsOf(command: Command, { texts }: Given): Arguments {
  const given = Object.fromEntries(
    Object.entries(command.input.properties).flatMap(([field, property]) => {
      const text = texts.get(flagOf(field));

      return text === undefined
        ? []
        : [[field, valueOf(text, property)] as const];
    }),
  );

  const checked = z.fromJSONSchema(command.input).safeParse(given);

  if (!checked.success) {
    const [field] = z
      .string()
      .array()
      .parse(
        checked.error.issues.map(({ path: [first] }) => String(first ?? "")),
      );

    const property = command.input.properties[field ?? ""];

    throw invalid(
      property && field
        ? `--${flagOf(field)} is missing or wrong. ${property.description}`
        : "The options don’t fit this command.",
      `Run \`asym schema ${command.words.join(" ")}\` to see what it takes.`,
    );
  }

  return given;
}

function hostIn(said: string): string | null {
  const [, https, host, path = ""] =
    /^(https:\/\/)?([^:/\\@?#%\s]+)(\/.*)?$/i.exec(said) ?? [];

  if (
    !host ||
    (path !== "" && path !== "/" && !(https && path === PUBLISHED.endpointPath))
  ) {
    return null;
  }

  const hostname = domainToASCII(host);

  return HOST.test(hostname) ? hostname : null;
}

export async function addressOf(
  ports: Ports,
  { texts }: Given,
): Promise<string> {
  const said = texts.get("address") ?? ports.env.ASYM_ADDRESS;

  if (said !== undefined) {
    const address = hostIn(said);

    if (address === null) {
      throw invalid(
        "--address needs the organization’s program address or host.",
        "Copy the address from Settings or enter the host alone, such as give.example.org.",
      );
    }

    return address;
  }

  const saved = await savedAddresses(ports);
  const [only] = saved;

  if (only === undefined) {
    throw new ProblemError(
      EXIT.signIn,
      "asym isn’t connected to an organization yet.",
      {
        code: "not_connected",
        suggestion: `Run \`${loginCommand("<address>")}\` with the organization’s own address.`,
      },
    );
  }

  if (saved.length > 1) {
    throw invalid(
      `asym is connected to ${saved.join(", ")}.`,
      "Say which one you mean with --address.",
    );
  }

  return only;
}
