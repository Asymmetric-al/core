import { describe, expect, it } from "vitest";
import { z } from "zod";

import {
  AGENT_CAPABILITIES,
  CAPABILITY_REGISTRY,
} from "../../../../../packages/auth/capabilities";
import {
  periodChangeScopeSchema,
  reportGapsScopeSchema,
  reportScopeSchema,
} from "../../../../../packages/api/src/admin/accounting/asked";
import {
  reportAnswerForAgentsSchema,
  reportGapsAnswerSchema,
} from "../../../../../packages/api/src/admin/accounting/reports-answer";
import {
  COMMAND_REGISTRY,
  publishedSchemas,
} from "../../../../../packages/api/src/command-registry";
import { defineEntry } from "../../../../../packages/api/src/command-registry/entry";
import {
  GAPS,
  REPORT,
} from "../../../apps/admin/app/accounting-reports-fixture";
import { CLOSING, LAST_MONTH, MONTHS, RECORDED } from "./accounting-answers";
import { freeTexts, requireNoLooseRecord } from "./free-texts";
import { ANY_FIELD, serverKnownFields } from "./server-known-fields";

const ACCOUNT_NUMBER = /^\d(?:[\d.-]{0,18}\d)?$/u;

const TREE_WITH_NAMES = z.object({
  name: z.string(),
  get parts() {
    return z.array(TREE_WITH_NAMES);
  },
});

const TREE_OF_NUMBERS = z.object({
  count: z.number(),
  get parts() {
    return z.array(TREE_OF_NUMBERS);
  },
});

const withoutNames = (json: string) =>
  z
    .record(z.string(), z.json())
    .parse(
      JSON.parse(json, (field, value: unknown) =>
        field === "name" ? undefined : value,
      ),
    );

const NAMES = COMMAND_REGISTRY.map(({ name }) => name);

const entryNamed = (name: string) => {
  const entry = COMMAND_REGISTRY.find((candidate) => candidate.name === name);

  if (!entry) {
    throw new Error(`No entry ${name}`);
  }

  return entry;
};

const publishedInputOf = (input: z.ZodObject) =>
  publishedSchemas(
    defineEntry({
      name: "sample.record.read",
      kind: "read",
      label: "Sample",
      meaning: "Shows a sample.",
      links: [],
      notSameAs: [],
      capability: "accounting.view",
      roleClasses: ["staff"],
      input,
      answer: z.object({ count: z.number() }),
      serverFills: [],
      agents: {
        open: true,
        tier: 1,
        answer: z.object({ count: z.number() }),
        leftOut: null,
      },
    }),
  ).input;

describe("AL-2898: the list of actions and reads", () => {
  it("opens to agents only what an agent may be given the right for", () => {
    const open = COMMAND_REGISTRY.filter(({ agents }) => agents.open);

    expect(open).not.toEqual([]);
    expect(
      open.filter(({ capability }) => !AGENT_CAPABILITIES.includes(capability)),
    ).toEqual([]);
  });

  it("holds two reads that are open to agents and one command that belongs to a person", () => {
    expect(
      COMMAND_REGISTRY.map(
        ({ name, kind, capability, roleClasses, agents }) => ({
          name,
          kind,
          capability,
          roleClasses,
          agents,
        }),
      ),
    ).toEqual([
      {
        name: "accounting.report.read",
        kind: "read",
        capability: "accounting.view",
        roleClasses: ["staff"],
        agents: {
          open: true,
          tier: 1,
          answer: reportAnswerForAgentsSchema,
          leftOut:
            "The names of accounts, funds and designations are left out, because people type them and a name can say who a protected worker is. A person sees them on the page.",
        },
      },
      {
        name: "accounting.report_gaps.read",
        kind: "read",
        capability: "accounting.view",
        roleClasses: ["staff"],
        agents: {
          open: true,
          tier: 1,
          answer: reportGapsAnswerSchema,
          leftOut: null,
        },
      },
      {
        name: "accounting.month.change",
        kind: "command",
        capability: "accounting.manage_setup",
        roleClasses: ["staff"],
        agents: {
          open: false,
          because: "Closing and reopening a month belongs to a person.",
        },
      },
    ]);
  });

  it("uses each name once", () => {
    expect(new Set(NAMES).size).toBe(NAMES.length);
  });

  it.each([
    ["accounting.report.read", reportScopeSchema],
    ["accounting.report_gaps.read", reportGapsScopeSchema],
    ["accounting.month.change", periodChangeScopeSchema],
  ])("%s holds the input schema of its handler, not a copy", (name, asked) => {
    expect(entryNamed(name).input).toBe(asked);
  });

  it("can't get another entry while Core runs", () => {
    expect(() => Object.assign(COMMAND_REGISTRY, [null])).toThrow(TypeError);
  });

  describe.each(COMMAND_REGISTRY)("$name", (entry) => {
    it("can't be changed while Core runs, nor opened to agents", () => {
      const decision: { open: boolean } = entry.agents;

      expect(() => {
        decision.open = !decision.open;
      }).toThrow(TypeError);

      for (const part of [
        entry,
        entry.roleClasses,
        entry.links,
        ...entry.links,
        entry.notSameAs,
        entry.serverFills,
      ]) {
        expect(() => Object.assign(part, { 0: "changed" })).toThrow(TypeError);
      }
    });

    it("names a right that exists and links only to other entries", () => {
      expect(Object.keys(CAPABILITY_REGISTRY)).toContain(entry.capability);
      expect(entry.roleClasses).not.toHaveLength(0);

      for (const { to } of entry.links) {
        expect(NAMES.filter((name) => name !== entry.name)).toContain(to);
      }
    });

    it("says in words what it is, with nothing left empty and no name from the database", () => {
      const words = [
        entry.label,
        entry.meaning,
        ...entry.links.map(({ verb }) => verb),
        ...entry.notSameAs,
        ...(entry.agents.open ? [] : [entry.agents.because]),
      ];

      expect(entry.notSameAs).not.toHaveLength(0);

      for (const text of words) {
        expect(text.trim()).toBe(text);
        expect(text).toMatch(/^[^_]+$/u);
      }
    });

    it("publishes both schemas as JSON Schema 2020-12", () => {
      const { input, answer } = publishedSchemas(entry);

      for (const schema of [input, answer]) {
        expect(schema.$schema).toBe(
          "https://json-schema.org/draft/2020-12/schema",
        );
      }
    });

    it("never asks for what the server knows, at any depth", () => {
      expect(serverKnownFields(publishedSchemas(entry).input)).toEqual([]);
    });

    it("publishes an answer schema that takes the recorded answers and refuses a changed one", () => {
      const published = z.fromJSONSchema(publishedSchemas(entry).answer);

      const answers = RECORDED.filter(
        ({ handler, status }) => handler === entry.name && status === 200,
      ).map(({ body }) => withoutNames(body));

      expect(answers).not.toHaveLength(0);

      for (const answer of answers) {
        expect(published.parse(answer)).toEqual(answer);
        expect(published.safeParse({ ...answer, donor: "1" }).success).toBe(
          false,
        );
        expect(published.safeParse({}).success).toBe(false);
      }
    });
  });

  it.each([
    ["accounting.report.read", MONTHS, ["firstMonth", "lastMonth"], []],
    ["accounting.report_gaps.read", LAST_MONTH, ["lastMonth"], ["lastMonth"]],
    [
      "accounting.month.change",
      CLOSING,
      ["action", "commandId", "expectedRevision", "periodStart", "reason"],
      ["action", "commandId", "expectedRevision", "periodStart", "reason"],
    ],
  ])(
    "%s publishes what people send without the legal entity",
    (name, sent, fields, required) => {
      const entry = entryNamed(name);
      const { input } = publishedSchemas(entry);
      const { legalEntityId, ...asked } = sent;

      expect(entry.input.safeParse(sent).success).toBe(true);
      expect(Object.keys(input.properties ?? {}).toSorted()).toEqual(fields);
      expect((input.required ?? []).toSorted()).toEqual(required);

      const published = z.fromJSONSchema(input);

      expect(published.parse(asked)).toEqual(asked);
      expect(published.safeParse({ ...asked, legalEntityId }).success).toBe(
        false,
      );
    },
  );
});

describe("AL-2898: the answers the pages are tested with", () => {
  it.each([
    ["accounting.report.read", { state: "found", report: REPORT }],
    ["accounting.report_gaps.read", { gaps: GAPS }],
  ])("fit the published answer of %s without the names", (name, answer) => {
    const published = z.fromJSONSchema(
      publishedSchemas(entryNamed(name)).answer,
    );

    const shown = withoutNames(JSON.stringify(answer));

    expect(published.parse(shown)).toEqual(shown);
  });

  it("say in words what each field means that a program may fill in", () => {
    const open = COMMAND_REGISTRY.filter(({ agents }) => agents.open);
    expect(open).not.toHaveLength(0);

    for (const entry of open) {
      const { properties = {} } = publishedSchemas(entry).input;
      expect(Object.keys(properties), entry.name).not.toHaveLength(0);

      for (const [field, schema] of Object.entries(properties)) {
        const { description } = z
          .object({ description: z.string().default("") })
          .parse(schema);

        expect(description, `${entry.name} ${field}`).toMatch(/\S{3,}.*\./);
      }
    }
  });

  it("let no text that a person typed reach an agent", () => {
    const open = COMMAND_REGISTRY.filter(({ agents }) => agents.open);
    expect(open).not.toHaveLength(0);

    expect(
      open.flatMap((entry) => freeTexts(publishedSchemas(entry).answer)),
    ).toEqual([]);

    for (const { answer, agents } of open) {
      requireNoLooseRecord(agents.open ? agents.answer : answer);
    }

    const typed = z.object({
      rows: z.array(z.object({ fundId: z.string(), note: z.string() })),
      name: z.string().nullable(),
    });

    expect(freeTexts(z.toJSONSchema(typed))).toEqual(["note", "name"]);
  });

  it.each([
    ["a pattern that takes any text", z.string().regex(/.+/u), ["note"]],
    [
      "a pattern that takes one name",
      z.string().regex(/^[A-Za-z]+$/u),
      ["note"],
    ],
    [
      "a pattern that takes small letters",
      z.string().regex(/^[a-z-]+$/u),
      ["note"],
    ],
    [
      "a pattern that takes John",
      z.string().regex(/^[A-Z][a-z]{3,}$/u),
      ["note"],
    ],
    [
      "a pattern that no answer uses today",
      z.string().regex(/^[0-9]+$/u),
      ["note"],
    ],
    ["an email address", z.email(), ["note"]],
    ["a web address", z.url(), ["note"]],
    ["a date", z.iso.date(), []],
    ["one of a few words", z.enum(["open", "closed"]).nullable(), []],
    ["texts by a known key", z.record(z.enum(["a"]), z.string()), ["note"]],
    ["numbers by a typed key", z.record(z.string(), z.number()), ["note"]],
    ["a pair", z.tuple([z.number(), z.string()]), ["note"]],
    ["a field that takes anything", z.unknown().optional(), ["note"]],
    [
      "a field that takes anything and says so",
      z.any().describe("Anything"),
      ["note"],
    ],
    ["a list of anything", z.array(z.unknown()), ["note"]],
    ["any JSON", z.json().optional(), ["note"]],
    [
      "an object that takes any other field",
      z.looseObject({ count: z.number() }),
      ["note"],
    ],
    [
      "an object that takes numbers under any other name",
      z.object({ count: z.number() }).catchall(z.number()),
      ["note"],
    ],
    ["a number of an account", z.string().regex(ACCOUNT_NUMBER), []],
    ["a list that holds itself", TREE_WITH_NAMES, ["name"]],
    ["a list that holds itself, without a text", TREE_OF_NUMBERS, []],
  ])("find typed text in %s", (_what, note, found) => {
    expect(freeTexts(z.toJSONSchema(z.object({ note })))).toEqual(found);
  });

  it("find typed text in a field that is only called number", () => {
    expect(freeTexts(z.toJSONSchema(z.object({ number: z.string() })))).toEqual(
      ["number"],
    );
  });

  it.each([
    z.unknown(),
    z.json(),
    z.record(z.string(), z.number()),
    z.array(z.string()),
    z.tuple([z.number(), z.string()]),
    z.union([z.number(), z.string()]),
    z.intersection(z.string(), z.string()),
    z.email(),
    z.url().nullable(),
    z.string().regex(/^.*$/u),
  ])("find typed text behind a field with the name of an ID (%#)", (fundId) => {
    expect(freeTexts(z.toJSONSchema(z.object({ fundId })))).toEqual(["fundId"]);
  });

  it.each([
    ["true", true],
    ["a reference to nothing", { $ref: "#/$defs/gone" }],
    ["a reference to another document", { $ref: "https://example.org/a" }],
    ["an object that doesn't refuse other fields", { type: "object" }],
    [
      "an object with known keys that doesn't say what they hold",
      { type: "object", propertyNames: { type: "string", enum: ["a"] } },
    ],
    ["a list that doesn't say of what", { type: "array" }],
  ])("find typed text in a schema that is %s", (_what, note) => {
    expect(
      freeTexts({
        type: "object",
        properties: { note },
        additionalProperties: false,
      }),
    ).toEqual(["note"]);
  });

  it("stop at a record that takes keys which its schema doesn't show", () => {
    const loose = z.looseRecord(z.enum(["a"]), z.number());

    expect(loose.safeParse({ a: 1, "John Doe": "typed" }).success).toBe(true);
    expect(() => requireNoLooseRecord(z.object({ note: loose }))).toThrow(
      /loose record/u,
    );
  });

  it("stop at a keyword that the check doesn't know, and name it", () => {
    expect(() =>
      freeTexts(z.toJSONSchema(z.object({ note: z.base64() }))),
    ).toThrow(/contentEncoding/u);
  });
});

describe("AL-2898: the check for what the server knows", () => {
  it.each([
    ["at the top", { legalEntityId: z.guid() }, ["legalEntityId"]],
    [
      "inside an object",
      { place: z.strictObject({ legalEntityId: z.guid() }) },
      ["legalEntityId"],
    ],
    [
      "inside a list",
      { places: z.array(z.strictObject({ legal_entity_id: z.guid() })) },
      ["legal_entity_id"],
    ],
    [
      "inside one of several choices",
      {
        place: z.union([
          z.string(),
          z.strictObject({ tenantId: z.guid().optional() }),
        ]),
      },
      ["tenantId"],
    ],
    [
      "as a user, an assignment, an agent or an organization",
      {
        userId: z.string(),
        assignment: z.string(),
        agentId: z.string(),
        organizationId: z.string(),
      },
      ["userId", "assignment", "agentId", "organizationId"],
    ],
    [
      "behind an object that takes any field",
      { filter: z.looseObject({ month: z.string() }) },
      [ANY_FIELD],
    ],
    [
      "behind a record of any names",
      { filter: z.record(z.string(), z.string()) },
      [ANY_FIELD],
    ],
    ["behind a field that takes anything", { rest: z.unknown() }, [ANY_FIELD]],
    [
      "behind a field that takes anything and says so in words",
      { rest: z.any().describe("Anything else").optional() },
      [ANY_FIELD],
    ],
    ["behind a list of anything", { rest: z.array(z.unknown()) }, [ANY_FIELD]],
    [
      "behind a choice that takes anything",
      { rest: z.union([z.string(), z.unknown()]) },
      [ANY_FIELD],
    ],
    [
      "as an entity, an actor, a membership, a principal or a service account",
      {
        entityId: z.guid(),
        org_id: z.guid(),
        actorId: z.guid(),
        membershipId: z.guid(),
        principal: z.string(),
        serviceAccountId: z.guid(),
        service_account: z.string(),
      },
      [
        "entityId",
        "org_id",
        "actorId",
        "membershipId",
        "principal",
        "serviceAccountId",
        "service_account",
      ],
    ],
  ])("finds it %s", (_place, fields, found) => {
    expect(serverKnownFields(publishedInputOf(z.strictObject(fields)))).toEqual(
      found,
    );
  });

  it("leaves alone what an entry may ask people for", () => {
    const asked = z.strictObject({
      personId: z.guid(),
      profileId: z.guid(),
      ownerId: z.guid(),
      accountId: z.guid(),
      contractorId: z.guid(),
      factor: z.number(),
      place: z.strictObject({}),
    });

    expect(serverKnownFields(publishedInputOf(asked))).toEqual([]);
  });

  it("finds an input that drops a field it doesn't know without a word", () => {
    expect(
      serverKnownFields(publishedInputOf(z.object({ month: z.string() }))),
    ).toEqual([ANY_FIELD]);
  });

  it("throws on an input that JSON Schema can't express, instead of publishing it as anything", () => {
    expect(() => publishedInputOf(z.strictObject({ day: z.date() }))).toThrow(
      /cannot be represented/u,
    );
  });
});
