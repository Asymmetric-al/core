import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { assert, afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { isObjectValue, isString } from "../../../apps/admin/lib/value-guards";
import {
  BasePayload,
  createPayloadRequest,
} from "../../../apps/admin/node_modules/payload/dist/index.js";

import type { FlattenedField } from "../../../apps/admin/node_modules/payload/dist/index.js";

type PayloadConfig = Awaited<
  (typeof import("../../../apps/admin/payload.config"))["default"]
>;

let config: PayloadConfig;

beforeAll(async () => {
  vi.stubEnv("PAYLOAD_DISABLE_SCHEMA_PUSH", "1");
  vi.stubEnv("RESEND_API_KEY", undefined);

  const { default: configured } =
    await import("../../../apps/admin/payload.config");

  config = await configured;
});

afterAll(() => vi.unstubAllEnvs());

const collectionContracts = [
  { slug: "site-presentations", versioned: false, authored: true },
  { slug: "pages", versioned: true, authored: true },
  { slug: "page-orders", versioned: false, authored: true },
  { slug: "navigation", versioned: false, authored: true },
  { slug: "forms", versioned: false, authored: true },
  { slug: "media", versioned: false, authored: true },
  { slug: "library-folders", versioned: false, authored: false },
  { slug: "library-placements", versioned: false, authored: false },
  { slug: "principal-links", versioned: false, authored: false },
];

describe("Web Studio product collections", () => {
  it("include only the reviewed collections beside Payload's own", () => {
    expect(
      config.collections
        .map(({ slug }) => slug)
        .filter((slug) => !slug.startsWith("payload-"))
        .sort(),
    ).toEqual(collectionContracts.map(({ slug }) => slug).sort());
  });
});

describe.each(collectionContracts)(
  "$slug storage contract (D-18: WP6 part 2b, plan 6.2)",
  ({ slug, versioned, authored }) => {
    it("retains the reviewed version-history setting", () => {
      const collection = config.collections.find(
        (entry) => entry.slug === slug,
      );

      if (!collection) {
        throw new Error(`Missing product collection: ${slug}`);
      }

      expect(Boolean(collection.versions)).toBe(versioned);
    });

    it("names its authors only through Payload's authorship, to principal-links (D-18: WP6 part 2b turns authorship on, index W6-R8)", () => {
      const collection = config.collections.find(
        (entry) => entry.slug === slug,
      );

      if (!collection) {
        throw new Error(`Missing product collection: ${slug}`);
      }

      const authors = collection.fields.filter(
        (field) =>
          "name" in field &&
          (field.name === "createdBy" || field.name === "updatedBy"),
      );

      expect(
        authors.map((field) => ("name" in field ? field.name : null)),
      ).toEqual(authored ? ["createdBy", "updatedBy"] : []);

      for (const field of authors) {
        expect(field).toMatchObject({
          type: "relationship",
          relationTo: ["principal-links"],
        });
      }
    });
  },
);

describe("Core CMS feature boundary", () => {
  it("turns off Payload telemetry", () => {
    expect(config.telemetry).toBe(false);
  });

  it("does not introduce a shared instruction-management collection", () => {
    expect(config.llmInstructions).toBe(false);
    expect(config.collections.map(({ slug }) => slug)).not.toContain(
      "payload-llm-instructions",
    );
  });
});

describe("the provider features Web Studio is built on (AL-1346)", () => {
  const product = () =>
    config.collections.filter(({ slug }) => !slug.startsWith("payload-"));

  it("stores no files, trash, folders or joins in the provider", () => {
    for (const collection of config.collections) {
      expect(Boolean(collection.upload), collection.slug).toBe(false);
      expect(Boolean(collection.trash), collection.slug).toBe(false);
      expect(Boolean(collection.hierarchy), collection.slug).toBe(false);
      expect(collection.joins, collection.slug).toEqual({});
      expect(collection.polymorphicJoins, collection.slug).toEqual([]);
    }
  });

  it("matches every group of a filter in every collection, after its own steps", async () => {
    const { applyEveryFilterGroup } =
      await import("../../../apps/admin/src/cms/tenancy/filter-groups");

    expect(config.collections.map(({ slug }) => slug)).toEqual(
      expect.arrayContaining([
        "pages",
        "payload-locked-documents",
        "payload-preferences",
      ]),
    );

    for (const { hooks, slug } of config.collections) {
      expect(hooks.beforeOperation?.at(-1), slug).toBe(applyEveryFilterGroup);
    }
  });

  it("has no globals, no second language and no renamed cookies", () => {
    expect(config.globals).toEqual([]);
    expect(config.localization).toBe(false);
    expect(config.cookiePrefix).toBe("payload");
  });

  it("links one document per relationship and hides no field from its readers by a field rule", () => {
    const seen: string[] = [];
    const exceptions: string[] = [];

    const visit = (fields: FlattenedField[], path: string) => {
      for (const field of fields) {
        const name = `${path}.${field.name}`;
        seen.push(name);

        const linksMany =
          (field.type === "relationship" || field.type === "upload") &&
          field.hasMany;

        if (linksMany || ("access" in field && field.access?.read)) {
          exceptions.push(name);
        }

        if ("flattenedFields" in field) {
          visit(field.flattenedFields, name);
        }

        if (field.type === "blocks") {
          for (const block of field.blocks) {
            if (isString(block)) {
              throw new TypeError(`Unresolved section: ${name}.${block}`);
            }

            visit(block.flattenedFields, `${name}.${block.slug}`);
          }
        }
      }
    };

    for (const collection of product()) {
      visit(collection.flattenedFields, collection.slug);
    }

    expect(seen).toEqual(
      expect.arrayContaining([
        "navigation.items.page",
        "pages.layout.hero.backgroundImage",
      ]),
    );
    expect(exceptions).toEqual([]);
  });

  it("signs nobody in with a password or a key of the provider's own", () => {
    const people = config.collections.find(
      ({ slug }) => slug === "principal-links",
    );

    expect(people?.auth).toMatchObject({ disableLocalStrategy: true });
    expect(people?.auth.useAPIKey).toBeFalsy();
    expect(people?.flattenedFields.map(({ name }) => name)).not.toContain(
      "sessions",
    );
  });

  it("installs no import, export or nested page plugin, and no client package of the provider", async () => {
    const { readFileSync } = await import("node:fs");
    const manifest = readFileSync("apps/admin/package.json", "utf-8");

    expect(
      [...manifest.matchAll(/"@payloadcms\/([^"]+)"/g)]
        .map(([, name = ""]) => name)
        .sort(),
    ).toEqual([
      "db-postgres",
      "email-resend",
      "next",
      "richtext-lexical",
      "ui",
    ]);
  });
});

describe("Web Studio display conventions", () => {
  it("uses the admin shell's light theme and neutral unset labels without replacing native title cells", () => {
    expect(config.admin.theme, "Web Studio must use the light theme").toBe(
      "light",
    );
    expect(
      config.i18n.translations?.en?.general?.noLabel,
      "Web Studio's empty label must be neutral",
    ).toBe("Not set");

    const serializedComponents = JSON.stringify({
      adminComponents: config.admin.components,
      collections: config.collections.map((collection) => ({
        slug: collection.slug,
        admin: collection.admin,
        fields: collection.fields,
      })),
    });

    expect(
      serializedComponents,
      "Web Studio must keep native title cells",
    ).not.toContain("StudioTitleCell");
  });

  it("shows dates in the short form the rest of Mission Control uses", () => {
    // "Nov 9, 2026, 3:45 PM", not Payload's "November 9th 2026, 3:45 PM",
    // which truncates on phone cards and widens list columns.
    expect(config.admin.dateFormat).toBe("MMM d, yyyy, h:mm a");
  });

  it("keeps page-builder internals out of list columns and filters", () => {
    const pages = config.collections.find(({ slug }) => slug === "pages");

    if (!pages) {
      throw new Error("Missing pages collection");
    }

    for (const name of ["layout", "content", "legacyContentFallback"]) {
      const field = pages.fields.find(
        (entry) => "name" in entry && entry.name === name,
      );

      // Payload 4: admin.disabled replaces disableListColumn/ListFilter.
      const admin = field?.admin;

      const disabled =
        admin && "disabled" in admin ? admin.disabled : undefined;

      if (!isObjectValue(disabled)) {
        throw new Error(`Missing disabled options for ${name}`);
      }

      expect(disabled.column, name).toBe(true);
      expect(disabled.filter, name).toBe(true);
    }
  });
});

describe("Payload's REST routes (AL-2675, WP2b slice C; plan 5.2)", () => {
  it("answer under /web-studio/api with GraphQL disabled after WP6 part 2a retires Payload GraphQL", () => {
    expect(config.routes.admin).toBe("/web-studio");
    expect(config.routes.api).toBe("/web-studio/api");
    expect(config.graphQL?.disable).toBe(true);
  });

  it("answer an anonymous Web Studio refusal with JSON that says why", async () => {
    const { webStudioRefusalAfterError } =
      await import("../../../apps/admin/src/cms/auth/web-studio-refusal");

    expect(config.hooks?.afterError).toContain(webStudioRefusalAfterError);
  });

  it("keeps Payload jobs disabled with no tasks, workflows, or autoRun because Payload's REST handler requests crons on every request", () => {
    const { jobs } = config;

    expect(jobs?.tasks ?? []).toEqual([]);
    expect(jobs?.workflows ?? []).toEqual([]);
    expect(jobs?.enabled).not.toBe(true);
    expect(jobs?.autoRun).toBeUndefined();
  });
});

describe("Payload's document locks stay inside the organization (AL-2675, council C3 and round 2 CR2)", () => {
  it("the built configuration admits no lock create, and only the selected organization's locks to read, take over or release (D-18: WP6 part 2b signs Web Studio in as principal-links)", async () => {
    // Payload builds the lock collection with every signed-in user allowed
    // every operation (payload/dist/locked-documents/config.js). The access is
    // set on the configuration Payload is built from, so a development
    // server's hot reload, which rebuilds the collections from a fresh
    // configuration without running onInit again, keeps it (CR2, lens 1 I2).
    const { lockAccessInOrganization, lockHeldByCaller } =
      await import("../../../apps/admin/src/cms/document-locks");

    const locks = config.collections.find(
      (collection) => collection.slug === "payload-locked-documents",
    );

    assert.isDefined(locks);
    const { access } = locks;
    assert.isDefined(access.create);
    const payload = new BasePayload();
    payload.config = config;

    const req = await createPayloadRequest({
      payload,
      user: {
        id: "00000000-0000-4000-8000-0000000000a1",
        collection: "principal-links",
      },
    });

    const createAllowed = await access.create({ req, slug: locks.slug });

    expect(createAllowed).toBe(false);

    const operations: ("read" | "update" | "delete")[] = [
      "read",
      "update",
      "delete",
    ];

    for (const operation of operations) {
      expect(access[operation], operation).toBe(lockAccessInOrganization);
    }

    expect(locks.hooks?.beforeChange).toContain(lockHeldByCaller);
    expect(config.onInit).toBeUndefined();
  });

  it("dispatches form-state and render-document through Web Studio's own rules from the Payload layout, and the two functions that open a list through its row limit, since Payload reads as many rows as a drawer asks for or a person has saved (AL-1416)", async () => {
    const { readFileSync } = await import("node:fs");
    const layout = readFileSync("apps/admin/app/(payload)/layout.tsx", "utf-8");
    expect(layout).toContain("serverFunctions: webStudioServerFunctions");
    expect(layout).toContain("runNamedServerFunction(args, ");
    expect(layout.match(/handleServerFunctions\(/g)).toHaveLength(1);

    const { webStudioServerFunctions } =
      await import("../../../apps/admin/src/cms/web-studio-server-functions");

    expect(Object.keys(webStudioServerFunctions)).toEqual([
      "form-state",
      "render-document",
      "render-list",
    ]);
  });

  it("uses every server function of the provider but those for scheduling, a second language and the table of a join field, which no collection has and which reads as many rows as it is asked for (AL-1416)", async () => {
    const { readFileSync } = await import("node:fs");

    const { WEB_STUDIO_SERVER_FUNCTIONS } =
      await import("../../../apps/admin/src/cms/web-studio-server-function");

    const registry = readFileSync(
      "apps/admin/node_modules/@payloadcms/ui/dist/utilities/serverFunctionRegistry.js",
      "utf-8",
    );

    const provided = [...registry.matchAll(/^ {2}'?([a-z-]+)'?: \w+,?$/gm)].map(
      ([, name = ""]) => name,
    );

    expect(provided).toEqual(
      expect.arrayContaining([...WEB_STUDIO_SERVER_FUNCTIONS]),
    );
    expect(
      provided.filter((name) => !WEB_STUDIO_SERVER_FUNCTIONS.has(name)),
    ).toEqual([
      "copy-data-from-locale",
      "get-upcoming-scheduled-publish",
      "schedule-publish",
      "table-state",
    ]);
    expect(
      config.collections.flatMap(({ joins, polymorphicJoins }) => [
        ...Object.values(joins).flat(),
        ...polymorphicJoins,
      ]),
    ).toEqual([]);
  });

  it("schedules no publication: the schedule-publish function queues jobs on publish permission alone", () => {
    for (const collection of config.collections) {
      const drafts = collection.versions && collection.versions.drafts;

      const schedulePublish = isObjectValue(drafts)
        ? drafts.schedulePublish
        : undefined;

      expect(Boolean(schedulePublish), collection.slug).toBe(false);
    }
  });
});

describe("Postgres adapter settings", () => {
  it("loads the migration configuration in plain Node with Payload’s TypeScript loader", () => {
    const admin = createRequire(
      new URL("../../../apps/admin/package.json", import.meta.url),
    );

    const loader = createRequire(admin.resolve("payload")).resolve("tsx");

    expect(() =>
      execFileSync(
        process.execPath,
        [
          "--import",
          loader,
          "--eval",
          'import("./apps/admin/payload.config.ts").then(config => config.default)',
        ],
        { stdio: "pipe", timeout: 30_000 },
      ),
    ).not.toThrow();
  });

  it("never lets Payload create a missing database or schema", () => {
    // The adapter keeps its options on the instance that init returns; init
    // only records the Payload reference and opens no connection.
    const payload = new BasePayload();
    payload.config = config;
    const adapter = config.db.init({ payload });

    if (!("schemaName" in adapter && "disableCreateDatabase" in adapter)) {
      throw new Error("Missing Postgres adapter settings");
    }

    expect(adapter.schemaName).toBe("cms");
    expect(adapter.disableCreateDatabase).toBe(true);
  });
});
