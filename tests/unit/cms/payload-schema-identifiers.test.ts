import { readdirSync, readFileSync } from "node:fs";
import net from "node:net";
import path from "node:path";

import { assert, afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import type { Payload } from "../../../apps/admin/node_modules/payload/dist/index.js";

let payload: Payload;
let tables: Payload["db"]["rawTables"];
const connect = vi.spyOn(net.Socket.prototype, "connect");
const fetch = vi.spyOn(globalThis, "fetch");

beforeAll(async () => {
  connect.mockImplementation(() => {
    throw new Error("Schema qualification must not open a connection");
  });
  fetch.mockImplementation(() => {
    throw new Error("Schema qualification must not make an HTTP request");
  });
  vi.stubEnv("PAYLOAD_DISABLE_SCHEMA_PUSH", "1");
  vi.stubEnv("RESEND_API_KEY", undefined);

  const [{ getPayload }, { default: configured }] = await Promise.all([
    import("../../../apps/admin/node_modules/payload/dist/index.js"),
    import("../../../apps/admin/payload.config"),
  ]);

  payload = await getPayload({
    config: { ...(await configured), telemetry: false },
    disableDBConnect: true,
  });
  tables = payload.db.rawTables;
}, 30_000);

afterAll(async () => {
  await payload?.destroy();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("Payload PostgreSQL schema", () => {
  it("keeps every generated identifier within PostgreSQL's 63-byte limit", () => {
    const overlong: string[] = [];

    for (const [name, table] of Object.entries(tables)) {
      assert.isDefined(table.indexes);
      assert.isDefined(table.foreignKeys);

      const identifiers = [
        name,
        ...Object.values(table.columns).map((column) => column.name),
        ...Object.values(table.indexes).map((index) => index.name),
        ...Object.values(table.foreignKeys).map((key) => key.name),
      ];

      overlong.push(
        ...identifiers.filter(
          (identifier) => Buffer.byteLength(identifier, "utf-8") > 63,
        ),
      );
    }

    expect(overlong).toEqual([]);
    expect(connect).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("includes private save receipts, folder audit and page checkpoints in the generated schema without exposing collections", () => {
    expect(payload.db.tables.menu_checkpoints).toBeDefined();
    expect(payload.collections).not.toHaveProperty("menu_checkpoints");
    expect(payload.db.tables.page_checkpoints).toBeDefined();
    expect(payload.collections).not.toHaveProperty("page_checkpoints");
    expect(payload.db.tables.save_receipts).toBeDefined();
    expect(payload.collections).not.toHaveProperty("save_receipts");
    expect(payload.db.tables.library_folder_audit).toBeDefined();
    expect(payload.collections).not.toHaveProperty("library_folder_audit");
  });

  it("needs no migration in either direction between the newest snapshot and the declared schema", async () => {
    const directory = path.resolve(
      import.meta.dirname,
      "../../../apps/admin/src/migrations",
    );

    const latest = readdirSync(directory)
      .filter((name) => name.endsWith(".json"))
      .sort()
      .at(-1);

    assert.isDefined(latest);

    const { generateDrizzleJson, generateMigration } =
      await payload.db.requireDrizzleKit();

    const postgresSnapshot = z.looseObject({
      dialect: z.literal("postgresql"),
      version: z.string(),
      tables: z.record(
        z.string(),
        z.looseObject({
          name: z.string(),
          columns: z.record(z.string(), z.looseObject({ name: z.string() })),
        }),
      ),
    });

    const declared = postgresSnapshot.parse(
      await generateDrizzleJson(payload.db.schema),
    );

    const snapshot = postgresSnapshot.parse(
      JSON.parse(readFileSync(path.join(directory, latest), "utf-8")),
    );

    const identifiers = (schema: typeof snapshot) =>
      Object.fromEntries(
        Object.entries(schema.tables).map(([key, table]) => [
          key,
          {
            name: table.name,
            columns: Object.values(table.columns)
              .map(({ name }) => name)
              .sort(),
          },
        ]),
      );

    expect(identifiers(snapshot)).toEqual(identifiers(declared));
    const up = await generateMigration(snapshot, declared);
    const down = await generateMigration(declared, snapshot);
    expect({ up, down }).toEqual({ up: [], down: [] });
    expect(connect).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("declares the private publication evidence and the folder audit sequence", async () => {
    const { getTableConfig } =
      await import("../../../apps/admin/node_modules/@payloadcms/db-postgres/dist/drizzle-proxy/pg-core.js");

    const declared = Object.values(payload.db.tables).map((table) =>
      getTableConfig(table),
    );

    const evidence = declared.find(
      ({ name }) => name === "publish_capacity_audit",
    );

    const folderAudit = declared.find(
      ({ name }) => name === "library_folder_audit",
    );

    assert.isDefined(evidence);
    assert.isDefined(folderAudit);
    expect(payload.collections).not.toHaveProperty("publish_capacity_audit");
    expect(
      evidence.columns
        .filter((column) => column.primary)
        .map((column) => column.name),
    ).toEqual(["id"]);
    expect(
      evidence.uniqueConstraints.map((key) =>
        key.columns.map((column) => column.name),
      ),
    ).toContainEqual(["tenant", "site_id", "attempt", "phase"]);
    expect(evidence.indexes.map(({ config }) => config.name)).toEqual([
      "publish_capacity_intent",
      "publish_capacity_request",
    ]);
    expect(
      folderAudit.columns.find((column) => column.name === "position"),
    ).toMatchObject({
      hasDefault: true,
      notNull: false,
      columnType: "PgBigSerial64",
    });
    expect(folderAudit.indexes.map(({ config }) => config.name)).toContain(
      "library_folder_latest",
    );
  });

  it("gives every table a key of one column, because Payload's development start cannot read a longer one", async () => {
    const { getTableConfig } =
      await import("../../../apps/admin/node_modules/@payloadcms/db-postgres/dist/drizzle-proxy/pg-core.js");

    expect(
      Object.entries(payload.db.tables)
        .filter(([, table]) => getTableConfig(table).primaryKeys.length > 0)
        .map(([name]) => name),
    ).toEqual([]);
  });

  it("keeps layout blocks in one JSON column, so no block or block-item table exists (D-18: WP6 part 2b sets blocksAsJSON, index 3)", () => {
    expect(
      Object.keys(tables).filter(
        (name) => name.includes("blocks") || name.includes("impact"),
      ),
    ).toEqual([]);
    assert.isDefined(tables.pages);
    assert.isDefined(tables._pages_v);
    expect(
      Object.values(tables.pages.columns).map(({ name }) => name),
    ).toContain("layout");
    expect(
      Object.values(tables._pages_v.columns).map(({ name }) => name),
    ).toContain("version_layout");
  });
});
