import { sql } from "@payloadcms/db-postgres";
import { getTableColumns } from "@payloadcms/db-postgres/drizzle";
import {
  check,
  foreignKey,
  index,
  pgSchema,
  text,
  timestamp,
  uuid,
  unique,
  uniqueIndex,
} from "@payloadcms/db-postgres/drizzle/pg-core";

import type { postgresAdapter } from "@payloadcms/db-postgres";
import type {
  AnyPgColumn,
  PgTable,
} from "@payloadcms/db-postgres/drizzle/pg-core";

const UUID_TEXT =
  "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$";

export type TenantConstraint = {
  table: string;
  name: string;
  kind: "unique" | "foreign key" | "check" | "unique index";
  definition: string;
};

const tenantCheck = (columnName: string) =>
  `CHECK (((${columnName} IS NOT NULL) AND ((${columnName})::text ~ '${UUID_TEXT}'::text)))`;

export const TENANT_CONSTRAINTS: readonly TenantConstraint[] = Object.freeze([
  {
    table: "site_presentations",
    name: "site_presentations_id_tenant_key",
    kind: "unique",
    definition: "UNIQUE (id, tenant)",
  },
  {
    table: "site_presentations",
    name: "site_presentations_tenant_check",
    kind: "check",
    definition: tenantCheck("tenant"),
  },
  {
    table: "pages",
    name: "pages_tenant_check",
    kind: "check",
    definition: tenantCheck("tenant"),
  },
  {
    table: "pages",
    name: "pages_site_required_check",
    kind: "check",
    definition: "CHECK ((site_id IS NOT NULL))",
  },
  {
    table: "pages",
    name: "pages_site_same_tenant_fk",
    kind: "foreign key",
    definition:
      "FOREIGN KEY (site_id, tenant) REFERENCES cms.site_presentations(id, tenant) ON DELETE RESTRICT",
  },
  {
    table: "pages",
    name: "pages_root_slug_key",
    kind: "unique index",
    definition:
      "CREATE UNIQUE INDEX pages_root_slug_key ON cms.pages USING btree (tenant, site_id, slug) WHERE (parent_page_id IS NULL)",
  },
  {
    table: "pages",
    name: "pages_child_slug_key",
    kind: "unique index",
    definition:
      "CREATE UNIQUE INDEX pages_child_slug_key ON cms.pages USING btree (tenant, site_id, parent_page_id, slug)",
  },
  {
    table: "_pages_v",
    name: "_pages_v_tenant_check",
    kind: "check",
    definition: tenantCheck("version_tenant"),
  },
  {
    table: "_pages_v",
    name: "_pages_v_site_required_check",
    kind: "check",
    definition: "CHECK ((version_site_id IS NOT NULL))",
  },
  {
    table: "_pages_v",
    name: "_pages_v_site_same_tenant_fk",
    kind: "foreign key",
    definition:
      "FOREIGN KEY (version_site_id, version_tenant) REFERENCES cms.site_presentations(id, tenant) ON DELETE RESTRICT",
  },
  {
    table: "navigation",
    name: "navigation_site_required_check",
    kind: "check",
    definition: "CHECK ((site_id IS NOT NULL))",
  },
  {
    table: "navigation",
    name: "navigation_tenant_check",
    kind: "check",
    definition: tenantCheck("tenant"),
  },
  {
    table: "navigation",
    name: "navigation_site_same_tenant_fk",
    kind: "foreign key",
    definition:
      "FOREIGN KEY (site_id, tenant) REFERENCES cms.site_presentations(id, tenant) ON DELETE RESTRICT",
  },
  {
    table: "forms",
    name: "forms_tenant_check",
    kind: "check",
    definition: tenantCheck("tenant"),
  },
  {
    table: "forms",
    name: "forms_locale_check",
    kind: "check",
    definition: "CHECK (((locale)::text = 'en'::text))",
  },
  {
    table: "forms",
    name: "forms_site_same_tenant_fk",
    kind: "foreign key",
    definition:
      "FOREIGN KEY (site_id, tenant) REFERENCES cms.site_presentations(id, tenant) ON DELETE RESTRICT",
  },
  {
    table: "forms",
    name: "forms_site_identity_key",
    kind: "unique",
    definition: "UNIQUE (tenant, site_id, locale, id)",
  },
  {
    table: "page_orders",
    name: "page_orders_tenant_check",
    kind: "check",
    definition: tenantCheck("tenant"),
  },
  {
    table: "page_orders",
    name: "page_orders_locale_check",
    kind: "check",
    definition: "CHECK (((locale)::text = 'en'::text))",
  },
  {
    table: "page_orders",
    name: "page_orders_position_check",
    kind: "check",
    definition: 'CHECK (("position" >= (0)::numeric))',
  },
  {
    table: "page_orders",
    name: "page_orders_site_same_tenant_fk",
    kind: "foreign key",
    definition:
      "FOREIGN KEY (site_id, tenant) REFERENCES cms.site_presentations(id, tenant) ON DELETE RESTRICT",
  },
  {
    table: "page_orders",
    name: "page_orders_page_key",
    kind: "unique",
    definition: "UNIQUE (tenant, site_id, locale, page_id)",
  },
  {
    table: "media",
    name: "media_tenant_check",
    kind: "check",
    definition: tenantCheck("tenant"),
  },
]);

type Columns = Record<string, AnyPgColumn>;

type SchemaHook = NonNullable<
  Parameters<typeof postgresAdapter>[0]["afterSchemaInit"]
>[number];

type ConstraintBuilder =
  | ReturnType<typeof check>
  | ReturnType<ReturnType<typeof unique>["on"]>
  | ReturnType<ReturnType<typeof uniqueIndex>["on"]>
  | ReturnType<typeof foreignKey>;

function column(columns: Columns, name: string): AnyPgColumn {
  const found = Object.values(columns).find(
    (candidate) => candidate.name === name,
  );

  if (!found) {
    throw new Error(`cms constraint: no column ${name}`);
  }

  return found;
}

const rawCheck = (name: string, definition: string) =>
  check(name, sql.raw(definition.replace(/^CHECK \((.*)\)$/s, "$1")));

export const addTenantConstraints: SchemaHook = ({ schema, extendTable }) => {
  schema.tables.save_receipts = pgSchema("cms").table(
    "save_receipts",
    {
      id: uuid("id").primaryKey().defaultRandom(),
      tenant: text("tenant").notNull(),
      locale: text("locale").notNull().default("en"),
      saveKey: uuid("save_key").notNull(),
      actor: uuid("actor").notNull(),
      operation: text("operation").notNull(),
      collection: text("collection").notNull(),
      documentId: uuid("document_id").notNull(),
      contentDigest: text("content_digest").notNull(),
      savedAt: timestamp("saved_at", { withTimezone: true }).notNull(),
      createdAt: timestamp("created_at", { withTimezone: true })
        .notNull()
        .defaultNow(),
    },
    (table) => [
      unique("save_receipts_tenant_locale_save_key_key").on(
        table.tenant,
        table.locale,
        table.saveKey,
      ),
      index("save_receipts_created_at_idx").on(table.createdAt),
      rawCheck("save_receipts_tenant_check", tenantCheck("tenant")),
      check("save_receipts_locale_check", sql`locale = 'en'`),
      check(
        "save_receipts_operation_check",
        sql`operation in ('create', 'update', 'restore')`,
      ),
      check(
        "save_receipts_digest_check",
        sql`content_digest ~ '^[0-9a-f]{64}$'`,
      ),
    ],
  );

  const presentations = schema.tables.site_presentations;

  if (!presentations) {
    throw new Error("cms constraint: missing table site_presentations");
  }

  const presentationColumns = getTableColumns<PgTable>(presentations);
  const presentationId = column(presentationColumns, "id");
  const presentationTenant = column(presentationColumns, "tenant");
  const byTable = new Map<string, TenantConstraint[]>();

  for (const constraint of TENANT_CONSTRAINTS) {
    const list = byTable.get(constraint.table) ?? [];
    list.push(constraint);
    byTable.set(constraint.table, list);
  }

  for (const [tableName, constraints] of byTable) {
    const targetTable = schema.tables[tableName];

    if (!targetTable) {
      throw new Error(`cms constraint: missing table ${tableName}`);
    }

    extendTable({
      table: targetTable,
      extraConfig: (t: Columns): Record<string, ConstraintBuilder> => {
        const entries: [string, ConstraintBuilder][] = constraints.map(
          (constraint) => {
            switch (constraint.kind) {
              case "check": {
                return [
                  constraint.name,
                  rawCheck(constraint.name, constraint.definition),
                ];
              }

              case "unique": {
                if (tableName === "forms") {
                  return [
                    constraint.name,
                    unique(constraint.name).on(
                      column(t, "tenant"),
                      column(t, "site_id"),
                      column(t, "locale"),
                      column(t, "id"),
                    ),
                  ];
                }

                if (tableName === "page_orders") {
                  return [
                    constraint.name,
                    unique(constraint.name).on(
                      column(t, "tenant"),
                      column(t, "site_id"),
                      column(t, "locale"),
                      column(t, "page_id"),
                    ),
                  ];
                }

                return [
                  constraint.name,
                  unique(constraint.name).on(
                    column(t, "id"),
                    column(t, "tenant"),
                  ),
                ];
              }

              case "unique index": {
                const address = uniqueIndex(constraint.name);
                const tenant = column(t, "tenant");
                const site = column(t, "site_id");
                const parent = column(t, "parent_page_id");
                const slug = column(t, "slug");

                return [
                  constraint.name,
                  constraint.name === "pages_root_slug_key"
                    ? address
                        .on(tenant, site, slug)
                        .where(sql.raw("parent_page_id IS NULL"))
                    : address.on(tenant, site, parent, slug),
                ];
              }

              case "foreign key": {
                const prefix = tableName === "_pages_v" ? "version_" : "";

                return [
                  constraint.name,
                  foreignKey({
                    name: constraint.name,
                    columns: [
                      column(t, `${prefix}site_id`),
                      column(t, `${prefix}tenant`),
                    ],
                    foreignColumns: [presentationId, presentationTenant],
                  }).onDelete("restrict"),
                ];
              }

              default: {
                const unknownKind: never = constraint.kind;
                throw new Error(
                  `cms constraint: unknown constraint kind ${JSON.stringify(unknownKind)} on ${constraint.name}`,
                );
              }
            }
          },
        );

        return Object.fromEntries(entries);
      },
    });
  }

  return schema;
};
