import { z } from "zod";

import { inOrder } from "./auditor-export-book";

import type { Json } from "@asym/database/types";

const nested = z.record(z.string(), z.json());

const list = z.array(z.json());

const scalar = z.union([
  z.string(),
  z.number().transform(String),
  z.boolean().transform((said) => (said ? "yes" : "no")),
  z.null(),
]);

export interface PolicyChoice {
  readonly choice: string;
  readonly answer: string | null;
}

export function flatPolicy(content: Json, choice = ""): PolicyChoice[] {
  const several = list.safeParse(content);

  if (several.success) {
    return several.data.flatMap((one, index) =>
      flatPolicy(one, `${choice}[${index + 1}]`),
    );
  }

  const object = nested.safeParse(content);

  return object.success
    ? inOrder(Object.entries(object.data), ([name]) => name).flatMap(
        ([name, value]) =>
          flatPolicy(value, choice === "" ? name : `${choice}.${name}`),
      )
    : [{ choice, answer: scalar.parse(content) }];
}
