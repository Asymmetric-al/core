import { z } from "zod";

import published from "./published.generated.json" with { type: "json" };

const jsonSchema = z.looseObject({
  type: z.literal("object"),
  properties: z.record(
    z.string(),
    z.looseObject({
      type: z.enum(["string", "integer", "array"]),
      description: z.string(),
    }),
  ),
  required: z.array(z.string()).optional(),
});

const publishedSchema = z.object({
  clientId: z.string(),
  endpointPath: z.string(),
  commands: z.array(
    z.object({
      name: z.string(),
      tool: z.string(),
      title: z.string(),
      description: z.string(),
      readOnly: z.literal(true),
      input: jsonSchema,
      answer: z.json(),
    }),
  ),
});

const wordsOf = (name: string) => name.replaceAll("_", "-").split(".");

const { commands, ...rest } = publishedSchema.parse(published);

export const PUBLISHED = rest;

export const COMMANDS = commands.map((command) => ({
  ...command,
  words: wordsOf(command.name),
}));

export type Command = (typeof COMMANDS)[number];

export const findCommand = (words: readonly string[]) =>
  COMMANDS.find((command) => command.words.join(" ") === words.join(" "));

export const searchCommands = (words: readonly string[]) =>
  COMMANDS.filter(({ name, title, description }) => {
    const text = `${name} ${title} ${description}`.toLowerCase();

    return words.every((word) => text.includes(word.toLowerCase()));
  });
