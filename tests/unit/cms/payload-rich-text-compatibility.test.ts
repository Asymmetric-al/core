import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import {
  configToJSONSchema,
  fieldsToJSONSchema,
} from "../../../apps/admin/node_modules/payload/dist/index.js";
import { z } from "../../../apps/admin/node_modules/zod/index.js";

import { isString } from "../../../apps/admin/lib/value-guards";

import type { FlattenedBlock } from "../../../apps/admin/node_modules/payload/dist/index.js";
import type { CmsRichTextDocument } from "../../../apps/admin/src/cms/create-from-template-payload-shapes";

type PayloadConfig = Awaited<
  (typeof import("../../../apps/admin/payload.config"))["default"]
>;

let config: PayloadConfig;

const schemaDefinitions = z.record(
  z.string(),
  z.record(z.string(), z.unknown()),
);

let entityDefinitions: z.infer<typeof schemaDefinitions>;

beforeAll(async () => {
  vi.stubEnv("PAYLOAD_DISABLE_SCHEMA_PUSH", "1");
  vi.stubEnv("BLOB_READ_WRITE_TOKEN", undefined);
  vi.stubEnv("RESEND_API_KEY", undefined);
  config = await (await import("../../../apps/admin/payload.config")).default;

  entityDefinitions = schemaDefinitions.parse(
    configToJSONSchema(config).jsonSchema.$defs,
  );
}, 30_000);

afterAll(() => vi.unstubAllEnvs());

const legacyDocument = {
  root: {
    type: "root",
    children: [
      {
        type: "legacy-core-node",
        version: 1,
        children: [
          { type: "custom-inline", version: 1, text: "Reviewed content" },
        ],
        customData: { variable: "supporter.name", retained: true },
      },
    ],
    direction: null,
    format: "",
    indent: 0,
    version: 1,
  },
  legacyMetadata: { revision: 7 },
} satisfies CmsRichTextDocument;

const sites = [
  { slug: "pages", field: "content" },
  { slug: "pages", field: "layout" },
];

function richTextBody(blocks: readonly (FlattenedBlock | string)[]) {
  let richText: FlattenedBlock | undefined;

  for (const block of blocks) {
    if (!isString(block) && block.slug === "rich-text") {
      richText = block;
      break;
    }
  }

  return richText?.flattenedFields.find((entry) => entry.name === "body");
}

function documentSchema(
  slug: string,
  name: string,
  variant: "input" | "output",
) {
  const collection = config.collections.find((entry) => entry.slug === slug);

  let field = collection?.flattenedFields.find((entry) => entry.name === name);

  if (field?.type === "blocks") {
    field = richTextBody(field.blocks);
  }

  if (field?.type !== "richText") {
    throw new Error(`Missing rich-text field: ${slug}.${name}`);
  }

  const definitions: Parameters<
    typeof fieldsToJSONSchema
  >[0]["interfaceNameDefinitions"] = new Map();

  const { properties } = fieldsToJSONSchema({
    config,
    fields: [field],
    collectionIDFieldTypes: {},
    interfaceNameDefinitions: definitions,
    typeStringDefinitions: new Set(),
    variant,
  });

  return z.fromJSONSchema({
    ...z.record(z.string(), z.unknown()).parse(properties[field.name]),
    $defs: {
      ...entityDefinitions,
      ...schemaDefinitions.parse(Object.fromEntries(definitions)),
    },
  });
}

describe.each(sites)(
  "$slug / $field rich-text boundary (D-18: WP6 part 2b leaves rich text on the one pages collection)",
  ({ slug, field }) => {
    it.each(["input", "output"] as const)(
      "preserves legacy/custom nodes and metadata in the %s schema",
      (variant) => {
        expect(
          documentSchema(slug, field, variant).parse(legacyDocument),
        ).toEqual(legacyDocument);
      },
    );

    it.each(["input", "output"] as const)(
      "retains the document envelope requirements in the %s schema",
      (variant) => {
        const schema = documentSchema(slug, field, variant);
        expect(schema.safeParse({ root: { type: "root" } }).success).toBe(
          false,
        );
        expect(
          schema.safeParse({
            ...legacyDocument,
            root: { ...legacyDocument.root, version: "invalid" },
          }).success,
        ).toBe(false);
      },
    );
  },
);
