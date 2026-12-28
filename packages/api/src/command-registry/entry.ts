import type { Capability, RoleClass } from "@asym/auth/context";
import type { z } from "zod";

interface PeopleOnly {
  readonly open: false;
  readonly because: string;
}

interface OpenToAgents {
  readonly open: true;
  readonly tier: 1;
}

interface Described<Input extends z.ZodObject, Answer extends z.ZodType> {
  readonly name: string;
  readonly label: string;
  readonly meaning: string;
  readonly links: readonly { readonly verb: string; readonly to: string }[];
  readonly notSameAs: readonly string[];
  readonly capability: Capability;
  readonly roleClasses: readonly RoleClass[];
  readonly input: Input;
  readonly answer: Answer;
  readonly serverFills: readonly (keyof z.input<Input> & string)[];
}

interface Read<
  Input extends z.ZodObject,
  Answer extends z.ZodType,
> extends Described<Input, Answer> {
  readonly kind: "read";
  readonly agents: PeopleOnly | OpenToAgents;
}

export interface OpenRead<
  Input extends z.ZodObject = z.ZodObject,
  Answer extends z.ZodType = z.ZodType,
> extends Read<Input, Answer> {
  readonly agents: OpenToAgents;
}

interface Command<
  Input extends z.ZodObject,
  Answer extends z.ZodType,
> extends Described<Input, Answer> {
  readonly kind: "command";
  readonly agents: PeopleOnly;
}

export type Entry<
  Input extends z.ZodObject = z.ZodObject,
  Answer extends z.ZodType = z.ZodType,
> = Read<Input, Answer> | Command<Input, Answer>;

export type AnswerOf<Named extends Entry> = z.infer<Named["answer"]>;

export function defineEntry<
  Input extends z.ZodObject,
  Answer extends z.ZodType,
>(entry: OpenRead<Input, Answer>): OpenRead<Input, Answer>;
export function defineEntry<
  Input extends z.ZodObject,
  Answer extends z.ZodType,
>(entry: Entry<Input, Answer>): Entry<Input, Answer>;
export function defineEntry(entry: Entry): Entry {
  const { agents, roleClasses, links, notSameAs, serverFills } = entry;

  for (const part of [
    agents,
    roleClasses,
    links,
    ...links,
    notSameAs,
    serverFills,
  ]) {
    Object.freeze(part);
  }

  return Object.freeze(entry);
}

export const accessOf = ({ capability, roleClasses }: Entry) => ({
  capability,
  roleClasses,
});
