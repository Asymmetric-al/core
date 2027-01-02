import { sql } from "@payloadcms/db-postgres";
import { getTableColumns } from "@payloadcms/db-postgres/drizzle";
import {
  bigserial,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgSchema,
  smallint,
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
    name: "pages_id_tenant_site_key",
    kind: "unique",
    definition: "UNIQUE (id, tenant, site_id)",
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
  {
    table: "library_folders",
    name: "library_folders_id_scope_key",
    kind: "unique",
    definition: "UNIQUE (id, tenant, site_id, locale)",
  },
  {
    table: "library_folders",
    name: "library_folders_tenant_check",
    kind: "check",
    definition: tenantCheck("tenant"),
  },
  {
    table: "library_folders",
    name: "library_folders_locale_check",
    kind: "check",
    definition: "CHECK (((locale)::text = 'en'::text))",
  },
  {
    table: "library_folders",
    name: "library_folders_revision_check",
    kind: "check",
    definition:
      "CHECK (((revision >= (1)::numeric) AND (revision = trunc(revision))))",
  },
  {
    table: "library_folders",
    name: "library_folders_no_self_parent_check",
    kind: "check",
    definition: "CHECK (((parent_id IS NULL) OR (parent_id <> id)))",
  },
  {
    table: "library_folders",
    name: "library_folders_site_same_tenant_fk",
    kind: "foreign key",
    definition:
      "FOREIGN KEY (site_id, tenant) REFERENCES cms.site_presentations(id, tenant) ON DELETE RESTRICT",
  },
  {
    table: "library_folders",
    name: "library_folders_parent_same_scope_fk",
    kind: "foreign key",
    definition:
      "FOREIGN KEY (parent_id, tenant, site_id, locale) REFERENCES cms.library_folders(id, tenant, site_id, locale) ON DELETE RESTRICT",
  },
  {
    table: "library_folders",
    name: "library_folders_root_name_key",
    kind: "unique index",
    definition:
      "CREATE UNIQUE INDEX library_folders_root_name_key ON cms.library_folders USING btree (tenant, site_id, locale, normalized_name) WHERE (parent_id IS NULL)",
  },
  {
    table: "library_folders",
    name: "library_folders_child_name_key",
    kind: "unique index",
    definition:
      "CREATE UNIQUE INDEX library_folders_child_name_key ON cms.library_folders USING btree (tenant, site_id, locale, parent_id, normalized_name)",
  },
  {
    table: "library_placements",
    name: "library_placements_page_key",
    kind: "unique",
    definition: "UNIQUE (page_id)",
  },
  {
    table: "library_placements",
    name: "library_placements_tenant_check",
    kind: "check",
    definition: tenantCheck("tenant"),
  },
  {
    table: "library_placements",
    name: "library_placements_locale_check",
    kind: "check",
    definition: "CHECK (((locale)::text = 'en'::text))",
  },
  {
    table: "library_placements",
    name: "library_placements_site_same_tenant_fk",
    kind: "foreign key",
    definition:
      "FOREIGN KEY (site_id, tenant) REFERENCES cms.site_presentations(id, tenant) ON DELETE RESTRICT",
  },
  {
    table: "library_placements",
    name: "library_placements_page_same_scope_fk",
    kind: "foreign key",
    definition:
      "FOREIGN KEY (page_id, tenant, site_id) REFERENCES cms.pages(id, tenant, site_id) ON DELETE CASCADE",
  },
  {
    table: "library_placements",
    name: "library_placements_folder_same_scope_fk",
    kind: "foreign key",
    definition:
      "FOREIGN KEY (folder_id, tenant, site_id, locale) REFERENCES cms.library_folders(id, tenant, site_id, locale) ON DELETE RESTRICT",
  },
]);

type Columns = Record<string, AnyPgColumn>;

type SchemaHook = NonNullable<
  Parameters<typeof postgresAdapter>[0]["afterSchemaInit"]
>[number];

type BeforeSchemaHook = NonNullable<
  Parameters<typeof postgresAdapter>[0]["beforeSchemaInit"]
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

type RawTablesMap = Parameters<BeforeSchemaHook>[0]["adapter"]["rawTables"];

function setRawColumnOnDelete(
  rawTables: RawTablesMap,
  tableName: string,
  columnKey: string,
  action: "cascade" | "restrict",
) {
  const rawColumn = rawTables[tableName]?.columns[columnKey];

  if (rawColumn && "reference" in rawColumn && rawColumn.reference) {
    rawColumn.reference.onDelete = action;
  }
}

export const configureFolderForeignKeyActions: BeforeSchemaHook = ({
  adapter,
  schema,
}) => {
  setRawColumnOnDelete(
    adapter.rawTables,
    "library_folders",
    "site",
    "restrict",
  );
  setRawColumnOnDelete(
    adapter.rawTables,
    "library_folders",
    "parent",
    "restrict",
  );
  setRawColumnOnDelete(
    adapter.rawTables,
    "library_placements",
    "site",
    "restrict",
  );
  setRawColumnOnDelete(
    adapter.rawTables,
    "library_placements",
    "page",
    "cascade",
  );
  setRawColumnOnDelete(
    adapter.rawTables,
    "library_placements",
    "folder",
    "restrict",
  );

  return schema;
};

function buildUniqueConstraint(constraint: TenantConstraint, t: Columns) {
  switch (constraint.name) {
    case "forms_site_identity_key": {
      return unique(constraint.name).on(
        column(t, "tenant"),
        column(t, "site_id"),
        column(t, "locale"),
        column(t, "id"),
      );
    }

    case "page_orders_page_key": {
      return unique(constraint.name).on(
        column(t, "tenant"),
        column(t, "site_id"),
        column(t, "locale"),
        column(t, "page_id"),
      );
    }

    case "pages_id_tenant_site_key": {
      return unique(constraint.name).on(
        column(t, "id"),
        column(t, "tenant"),
        column(t, "site_id"),
      );
    }

    case "library_folders_id_scope_key": {
      return unique(constraint.name).on(
        column(t, "id"),
        column(t, "tenant"),
        column(t, "site_id"),
        column(t, "locale"),
      );
    }

    case "library_placements_page_key": {
      return unique(constraint.name).on(column(t, "page_id"));
    }

    default: {
      return unique(constraint.name).on(column(t, "id"), column(t, "tenant"));
    }
  }
}

function buildUniqueIndexConstraint(constraint: TenantConstraint, t: Columns) {
  const target = uniqueIndex(constraint.name);

  switch (constraint.name) {
    case "pages_root_slug_key": {
      return target
        .on(column(t, "tenant"), column(t, "site_id"), column(t, "slug"))
        .where(sql.raw("parent_page_id IS NULL"));
    }

    case "pages_child_slug_key": {
      return target.on(
        column(t, "tenant"),
        column(t, "site_id"),
        column(t, "parent_page_id"),
        column(t, "slug"),
      );
    }

    case "library_folders_root_name_key": {
      return target
        .on(
          column(t, "tenant"),
          column(t, "site_id"),
          column(t, "locale"),
          column(t, "normalized_name"),
        )
        .where(sql.raw("parent_id IS NULL"));
    }

    case "library_folders_child_name_key": {
      return target.on(
        column(t, "tenant"),
        column(t, "site_id"),
        column(t, "locale"),
        column(t, "parent_id"),
        column(t, "normalized_name"),
      );
    }

    default: {
      throw new Error(
        `cms constraint: unknown unique index ${constraint.name}`,
      );
    }
  }
}

function buildForeignKeyConstraint(
  constraint: TenantConstraint,
  tableName: string,
  t: Columns,
  refs: {
    presentationId: AnyPgColumn;
    presentationTenant: AnyPgColumn;
    pageId: AnyPgColumn;
    pageTenant: AnyPgColumn;
    pageSite: AnyPgColumn;
    folderId: AnyPgColumn;
    folderTenant: AnyPgColumn;
    folderSite: AnyPgColumn;
    folderLocale: AnyPgColumn;
  },
) {
  switch (constraint.name) {
    case "library_folders_parent_same_scope_fk": {
      return foreignKey({
        name: constraint.name,
        columns: [
          column(t, "parent_id"),
          column(t, "tenant"),
          column(t, "site_id"),
          column(t, "locale"),
        ],
        foreignColumns: [
          refs.folderId,
          refs.folderTenant,
          refs.folderSite,
          refs.folderLocale,
        ],
      }).onDelete("restrict");
    }

    case "library_placements_page_same_scope_fk": {
      return foreignKey({
        name: constraint.name,
        columns: [
          column(t, "page_id"),
          column(t, "tenant"),
          column(t, "site_id"),
        ],
        foreignColumns: [refs.pageId, refs.pageTenant, refs.pageSite],
      }).onDelete("cascade");
    }

    case "library_placements_folder_same_scope_fk": {
      return foreignKey({
        name: constraint.name,
        columns: [
          column(t, "folder_id"),
          column(t, "tenant"),
          column(t, "site_id"),
          column(t, "locale"),
        ],
        foreignColumns: [
          refs.folderId,
          refs.folderTenant,
          refs.folderSite,
          refs.folderLocale,
        ],
      }).onDelete("restrict");
    }

    default: {
      const prefix = tableName === "_pages_v" ? "version_" : "";

      return foreignKey({
        name: constraint.name,
        columns: [column(t, `${prefix}site_id`), column(t, `${prefix}tenant`)],
        foreignColumns: [refs.presentationId, refs.presentationTenant],
      }).onDelete("restrict");
    }
  }
}

function extraTableIndexes(
  tableName: string,
  t: Columns,
): [string, ConstraintBuilder][] {
  switch (tableName) {
    case "_pages_v": {
      return [
        [
          "page_history_order_idx",
          index("page_history_order_idx").on(
            column(t, "parent_id"),
            column(t, "updated_at"),
            column(t, "id"),
          ),
        ],
      ];
    }

    case "pages": {
      return [
        [
          "pages_library_scope_idx",
          index("pages_library_scope_idx").on(
            column(t, "tenant"),
            column(t, "site_id"),
            column(t, "family"),
            column(t, "updated_at"),
            column(t, "id"),
          ),
        ],
      ];
    }

    case "library_folders": {
      return [
        [
          "library_folders_scope_idx",
          index("library_folders_scope_idx").on(
            column(t, "tenant"),
            column(t, "site_id"),
            column(t, "locale"),
          ),
        ],
      ];
    }

    case "library_placements": {
      return [
        [
          "library_placements_folder_scope_idx",
          index("library_placements_folder_scope_idx").on(
            column(t, "tenant"),
            column(t, "site_id"),
            column(t, "locale"),
            column(t, "folder_id"),
            column(t, "page_id"),
          ),
        ],
        [
          "library_placements_scope_page_idx",
          index("library_placements_scope_page_idx").on(
            column(t, "tenant"),
            column(t, "site_id"),
            column(t, "locale"),
            column(t, "page_id"),
          ),
        ],
      ];
    }

    default: {
      return [];
    }
  }
}

export const addTenantConstraints: SchemaHook = ({ schema, extendTable }) => {
  const presentations = schema.tables.site_presentations;

  if (!presentations) {
    throw new Error("cms constraint: missing table site_presentations");
  }

  const pages = schema.tables.pages;

  if (!pages) {
    throw new Error("cms constraint: missing table pages");
  }

  const folders = schema.tables.library_folders;

  if (!folders) {
    throw new Error("cms constraint: missing table library_folders");
  }

  const presentationColumns = getTableColumns<PgTable>(presentations);
  const pageColumns = getTableColumns<PgTable>(pages);
  const folderColumns = getTableColumns<PgTable>(folders);

  const refs = {
    presentationId: column(presentationColumns, "id"),
    presentationTenant: column(presentationColumns, "tenant"),
    pageId: column(pageColumns, "id"),
    pageTenant: column(pageColumns, "tenant"),
    pageSite: column(pageColumns, "site_id"),
    folderId: column(folderColumns, "id"),
    folderTenant: column(folderColumns, "tenant"),
    folderSite: column(folderColumns, "site_id"),
    folderLocale: column(folderColumns, "locale"),
  };

  const versions = schema.tables._pages_v;

  if (!versions) {
    throw new Error("cms constraint: missing table _pages_v");
  }

  const versionId = column(getTableColumns<PgTable>(versions), "id");

  const navigation = schema.tables.navigation;

  if (!navigation) {
    throw new Error("cms constraint: missing table navigation");
  }

  const menuId = column(getTableColumns<PgTable>(navigation), "id");

  schema.tables.menu_checkpoints = pgSchema("cms").table(
    "menu_checkpoints",
    {
      id: uuid("id").primaryKey().defaultRandom(),
      tenant: text("tenant").notNull(),
      siteId: uuid("site_id").notNull(),
      locale: text("locale").notNull().default("en"),
      menuId: uuid("menu_id")
        .notNull()
        .references(() => menuId, { onDelete: "cascade" }),
      savedAt: timestamp("saved_at", { withTimezone: true }).notNull(),
      snapshot: jsonb("snapshot").notNull(),
      actor: uuid("actor"),
      cause: text("cause").notNull(),
      createdAt: timestamp("created_at", { withTimezone: true })
        .notNull()
        .defaultNow(),
    },
    (table) => [
      unique("menu_checkpoints_event_key").on(
        table.menuId,
        table.savedAt,
        table.cause,
      ),
      rawCheck("menu_checkpoints_tenant_check", tenantCheck("tenant")),
      check("menu_checkpoints_locale_check", sql`locale = 'en'`),
      check(
        "menu_checkpoints_cause_check",
        sql`cause in ('saved','taken_over','conflict','before_restore','restored')`,
      ),
    ],
  );

  schema.tables.page_checkpoints = pgSchema("cms").table(
    "page_checkpoints",
    {
      id: uuid("id").primaryKey().defaultRandom(),
      tenant: text("tenant").notNull(),
      locale: text("locale").notNull().default("en"),
      pageId: uuid("page_id").notNull(),
      versionId: uuid("version_id")
        .notNull()
        .references(() => versionId, { onDelete: "cascade" }),
      actor: uuid("actor").notNull(),
      cause: text("cause").notNull(),
      createdAt: timestamp("created_at", { withTimezone: true })
        .notNull()
        .defaultNow(),
    },
    (table) => [
      unique("page_checkpoints_event_key").on(
        table.tenant,
        table.locale,
        table.pageId,
        table.versionId,
        table.cause,
      ),
      index("page_checkpoints_version_idx").on(table.versionId),
      rawCheck("page_checkpoints_tenant_check", tenantCheck("tenant")),
      check("page_checkpoints_locale_check", sql`locale = 'en'`),
      check(
        "page_checkpoints_cause_check",
        sql`cause in ('saved', 'autosave', 'taken_over', 'conflict', 'before_restore', 'restored')`,
      ),
    ],
  );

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
      result: jsonb("result"),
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

  schema.tables.publish_capacity_audit = pgSchema("cms").table(
    "publish_capacity_audit",
    {
      id: uuid("id").primaryKey().defaultRandom(),
      tenant: text("tenant").notNull(),
      siteId: uuid("site_id").notNull(),
      actor: uuid("actor").notNull(),
      attempt: uuid("attempt").notNull(),
      requestKey: uuid("request_key"),
      pageId: uuid("page_id"),
      navigationId: uuid("navigation_id"),
      intentId: uuid("intent_id"),
      phase: text("phase").notNull(),
      recordedAt: timestamp("recorded_at", { withTimezone: true })
        .notNull()
        .default(sql`clock_timestamp()`),
      build: text("build"),
      appProfile: integer("app_profile").notNull(),
      databaseProfile: smallint("database_profile"),
    },
    (table) => [
      unique("publish_capacity_attempt_phase_key").on(
        table.tenant,
        table.siteId,
        table.attempt,
        table.phase,
      ),
      index("publish_capacity_intent")
        .on(table.tenant, table.siteId, table.intentId)
        .where(sql`intent_id IS NOT NULL`),
      index("publish_capacity_request")
        .on(table.tenant, table.siteId, table.requestKey)
        .where(sql`request_key IS NOT NULL`),
      check(
        "publish_capacity_audit_tenant_check",
        sql.raw(`tenant ~ '${UUID_TEXT}'`),
      ),
      check(
        "publish_capacity_audit_phase_check",
        sql`phase IN ('started', 'intent', 'published', 'replay', 'refused', 'unknown', 'history_cleaned')`,
      ),
      check(
        "publish_capacity_audit_build_check",
        sql`build ~ '^([0-9a-f]{40}|[0-9a-f]{64})$'`,
      ),
      check("publish_capacity_audit_app_profile_check", sql`app_profile > 0`),
      check(
        "publish_capacity_audit_database_profile_check",
        sql`database_profile > 0`,
      ),
      check(
        "publish_capacity_document_check",
        sql`page_id IS NOT NULL OR navigation_id IS NOT NULL`,
      ),
      check(
        "publish_capacity_intent_check",
        sql`phase NOT IN ('intent', 'published', 'replay') OR intent_id IS NOT NULL`,
      ),
    ],
  );

  schema.tables.library_folder_audit = pgSchema("cms").table(
    "library_folder_audit",
    {
      id: uuid("id").primaryKey().defaultRandom(),
      tenant: text("tenant").notNull(),
      siteId: uuid("site_id").notNull(),
      locale: text("locale").notNull().default("en"),
      actor: uuid("actor").notNull(),
      commandKey: uuid("command_key").notNull(),
      action: text("action").notNull(),
      folderId: uuid("folder_id"),
      fromParentId: uuid("from_parent_id"),
      toParentId: uuid("to_parent_id"),
      itemCount: integer("item_count").notNull().default(0),
      childFolderCount: integer("child_folder_count").notNull().default(0),
      consequenceDigest: text("consequence_digest"),
      revision: integer("revision"),
      position: bigserial("position", { mode: "bigint" }),
      appProfile: integer("app_profile"),
      createdAt: timestamp("created_at", { withTimezone: true })
        .notNull()
        .defaultNow(),
    },
    (table) => [
      foreignKey({
        name: "library_folder_audit_site_fk",
        columns: [table.siteId, table.tenant],
        foreignColumns: [refs.presentationId, refs.presentationTenant],
      }).onDelete("restrict"),
      uniqueIndex("library_folder_latest")
        .on(
          table.tenant,
          table.siteId,
          table.locale,
          table.position.desc().nullsFirst(),
        )
        .where(sql`position IS NOT NULL`),
      index("library_folder_audit_scope_idx").on(
        table.tenant,
        table.siteId,
        table.createdAt,
      ),
      rawCheck("library_folder_audit_tenant_check", tenantCheck("tenant")),
      check("library_folder_audit_locale_check", sql`locale = 'en'`),
      check(
        "library_folder_audit_action_check",
        sql`action in ('create', 'rename', 'move_folder', 'move_items', 'remove')`,
      ),
      check(
        "library_folder_audit_counts_check",
        sql`item_count >= 0 and child_folder_count >= 0`,
      ),
      check("library_folder_audit_app_profile_check", sql`app_profile > 0`),
    ],
  );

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
                return [constraint.name, buildUniqueConstraint(constraint, t)];
              }

              case "unique index": {
                return [
                  constraint.name,
                  buildUniqueIndexConstraint(constraint, t),
                ];
              }

              case "foreign key": {
                return [
                  constraint.name,
                  buildForeignKeyConstraint(constraint, tableName, t, refs),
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

        return Object.fromEntries([
          ...entries,
          ...extraTableIndexes(tableName, t),
        ]);
      },
    });
  }

  return schema;
};
