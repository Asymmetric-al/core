/**
 * AL-2674 (WP1, slice 1.1b; plan 7.1, audit NR-19): the field-policy census is
 * a classification manifest kept in the repository. These checks need no
 * database: they drive the gate's own functions with the committed manifest
 * and with a catalog built from it, and mutate one thing at a time.
 *
 * The fidelity check proves the conversion: every column the AL-491 census and
 * its three reviewed supplements classified keeps its category and its flags
 * on all five surfaces, or is gone from the manifest, which the gate holds
 * equal to the migrated schema (so it is gone from the schema too). A later
 * package may add or drop columns freely and touches no test here; a change
 * to an existing column's classification is a reviewed decision and is
 * recorded by updating that expectation here. Council round 1 (F1) replaced
 * the pinned totals (nine record types, 176 columns, 880 rows) with that
 * subset check and counts derived from the manifest.
 */
import { z } from "zod";
import {
  cpSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  appendFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import * as H from "./privileges-harness";

type Field = {
  type?: string;
  nullable?: boolean;
  generated?: string | null;
  default?: string | null;
  category?: string;
  semantic_category?: string;
  processor_identifier?: boolean;
  mission_control?: string;
  donor?: string;
  missionary?: string;
  public?: string;
  export?: string;
};

type Manifest = {
  surfaces: string[];
  categories: string[];
  processor_identifiers: string[];
  reserved_record_types: Record<string, { physically_absent: boolean }>;
  internal_unprojected_tables: Record<string, string>;
  pinned_sources: { path: string; sha256: string }[];
  record_types: Record<string, Record<string, Field>>;
};

type Catalog = {
  relations: string[];
  columns: {
    record_type: string;
    field_key: string;
    type: unknown;
    nullable: unknown;
    generated: unknown;
    default: unknown;
  }[];
  base_tables?: unknown;
  reserved_present: string[];
  rows: PolicyRow[];
  anon_readable?: unknown;
};

type PolicyRow = {
  record_type: string;
  field_key: string;
  surface: string;
  tenant_id: string | null;
  visible: boolean;
  editable: boolean;
  exportable: boolean;
  sensitivity_category: string;
};

type Gate = {
  SURFACES: string[];
  loadManifest: (root?: string) => Manifest;
  manifestColumns: (
    m: Manifest,
    physicalOnly?: boolean,
  ) => ({ recordType: string; name: string } & Field)[];
  expectedFieldPolicyRows: (m: Manifest) => PolicyRow[];
  manifestProblems: (m: Manifest, options?: { root?: string }) => string[];
  catalogProblems: (m: Manifest, c: Catalog) => string[];
  catalogSql: (m: Manifest) => string;
  isLocalDatabaseUrl: (url: string) => boolean;
  HOST_PROJECTION_FLOORS: Record<string, { category: string; floor: string }>;
};

let gate: Gate;
const temps: string[] = [];

beforeAll(async () => {
  gate = await import("../../../../scripts/verify/field-policy-census.mjs");
});

afterAll(() =>
  temps.forEach((d) => rmSync(d, { recursive: true, force: true })),
);

function required<T>(entry: T | undefined) {
  if (entry === undefined) {
    throw new TypeError("Missing field policy fixture entry");
  }

  return entry;
}

const censusColumn = z.looseObject({
  name: z.string(),
  type: z.string(),
  nullable: z.boolean(),
  category: z.string(),
  semantic_category: z.string(),
  processor_identifier: z.boolean(),
  policies: z.record(
    z.string(),
    z.object({
      visible: z.boolean(),
      editable: z.boolean(),
      exportable: z.boolean(),
    }),
  ),
});

const supplementColumn = censusColumn.extend({ recordType: z.string() });

function readCensus() {
  const census: unknown = JSON.parse(H.read(`${H.FP}/census-v1.json`));

  return z
    .object({
      surfaces: z.array(z.string()),
      relations: z.array(
        z.object({
          record_type: z.string(),
          disposition: z.string(),
          columns: z.array(censusColumn).nullish(),
        }),
      ),
      repository_supplements: z.array(z.object({ artifact: z.string() })),
    })
    .parse(census);
}

const manifest = (): Manifest => structuredClone(gate.loadManifest());

const EXISTING_RESERVED = [
  "gift_receipt_records",
  "contribution_receipt_snapshots",
];

/** The catalog a database migrated from this tree would return. */
function catalogOf(m: Manifest): Catalog {
  return {
    relations: Object.keys(m.record_types).sort(),
    columns: gate.manifestColumns(m, true).map((c) => ({
      record_type: c.recordType,
      field_key: c.name,
      type: c.type,
      nullable: c.nullable,
      generated: c.generated ?? null,
      default: "default" in c ? c.default : null,
    })),
    base_tables: [
      ...Object.keys(m.record_types),
      ...Object.keys(m.internal_unprojected_tables),
      ...EXISTING_RESERVED,
    ],
    reserved_present: [],
    rows: gate.expectedFieldPolicyRows(m),
    anon_readable: [],
  };
}

test("classifies derived CRM report fields for bulk Mission Control export, not as a public table", () => {
  // D-18: projection-only report fields must increase policy coverage without blessing a physical relation.
  const m = manifest();

  const reportRows = gate
    .expectedFieldPolicyRows(m)
    .filter((row) => row.record_type === "crm_report_groups");

  expect(
    reportRows
      .filter((row) => row.surface === "mission_control" && row.exportable)
      .map((row) => row.field_key)
      .sort(),
  ).toEqual([
    "currency",
    "donor_count",
    "gift_count",
    "label",
    "last_gift_at",
    "net_amount_cents",
    "report_complete",
    "report_gift_limit",
  ]);
  expect(
    reportRows.filter(
      (row) =>
        row.surface !== "mission_control" && (row.visible || row.exportable),
    ),
  ).toEqual([]);
  expect(m.record_types).not.toHaveProperty("crm_report_groups");
  expect(gate.catalogProblems(m, catalogOf(m))).toEqual([]);
  expect(
    gate.catalogProblems(m, {
      ...catalogOf(m),
      reserved_present: ["crm_report_groups"],
    }),
  ).toContainEqual(
    expect.stringMatching(/^RESERVED public\.crm_report_groups/),
  );
  m.record_types.crm_report_groups = {};
  expect(gate.manifestProblems(m)).toContain(
    "DERIVED crm_report_groups is also a physical record type",
  );
});

test("classifies ministry_profile_revisions so projected columns match donor, missionary and public projections while staff columns stay on mission_control (AL-2680 R14)", () => {
  const m = manifest();

  const rows = gate
    .expectedFieldPolicyRows(m)
    .filter((row) => row.record_type === "ministry_profile_revisions");

  const visibleOn = (surface: string) =>
    rows
      .filter((row) => row.surface === surface && row.visible)
      .map((row) => row.field_key)
      .sort();

  const projected = ["display_name", "photo_asset_id", "story", "tagline"];

  for (const surface of ["donor", "missionary", "public"]) {
    expect(visibleOn(surface), surface).toEqual(projected);
  }

  expect(visibleOn("export")).toEqual([]);
  expect(rows.filter((row) => row.editable || row.exportable)).toEqual([]);

  for (const field of ["story", "tagline", "photo_asset_id"]) {
    expect(m.record_types.ministry_profile_revisions?.[field]?.category).toBe(
      "public",
    );
  }

  expect(
    m.record_types.ministry_profile_revisions?.display_name?.category,
  ).toBe("contact");
  expect(gate.manifestProblems(m)).toEqual([]);
  expect(gate.catalogProblems(m, catalogOf(m))).toEqual([]);
});

const codes = (problems: string[]) =>
  problems.map((p) => p.split(" ").slice(0, 2).join(" "));

/**
 * The donors column the drop cases remove: any classified column will do, so
 * the last one that no other case names and that is no processor identifier.
 * Council round 1 (F1): a package that drops a column touches no test here.
 */
function droppable(m: Manifest) {
  const named = new Set(["email", "email_normalized", "email_verified_at"]);

  const column = Object.keys(m.record_types.donors ?? {})
    .reverse()
    .find((n) => !named.has(n) && !m.processor_identifiers.includes(n));

  if (!column) {
    throw new Error("the manifest classifies no donors column");
  }

  return column;
}

const RULED_DEPARTURES = {
  "donations.payment_method": { missionary: "---" },
  "donor_pledges.payment_method": { missionary: "---" },
  "missionaries.id": { category: "public", public: "v--" },
  "missionaries.social_links": { category: "contact", missionary: "ve-" },
} satisfies Record<string, Record<string, string>>;

describe("AL-2674 manifest: the committed file", () => {
  it("passes every manifest check and matches a catalog built from itself", () => {
    const m = manifest();
    expect(gate.manifestProblems(m)).toEqual([]);
    expect(gate.catalogProblems(m, catalogOf(m))).toEqual([]);
  });

  it("still classifies every record type the AL-491 census classified, with five rows per column", () => {
    const m = manifest();
    const census = readCensus();

    const classified = census.relations
      .filter((r: { disposition: string }) => r.disposition === "present")
      .map((r: { record_type: string }) => r.record_type);

    expect(classified).toEqual([
      "donations",
      "donor_pledges",
      "donors",
      "member_care_activities",
      "member_care_goals",
      "member_care_private_notes",
      "member_care_requirements",
      "missionaries",
      "profiles",
    ]);
    // A package that drops a whole classified table updates this list
    // (docs/security/field-policies/README.md, "Dropping a column").
    expect(Object.keys(m.record_types)).toEqual(
      expect.arrayContaining(classified),
    );
    expect(gate.manifestColumns(m).length).toBeGreaterThan(0);
    expect(gate.expectedFieldPolicyRows(m)).toHaveLength(
      gate.manifestColumns(m).length * gate.SURFACES.length,
    );
    expect(m.surfaces).toEqual(gate.SURFACES);
  });

  it("keeps every AL-491 census and supplement classification exactly (fidelity of the conversion) (D-18, AL-2678: profiles.user_id became NOT NULL under W5-R3, as missionaries.tenant_id did before; D-18, AL-2681: and donations.tenant_id under W8-R16, behind its migration's count gate; D-18, AL-2680: missionaries.id became public and visible on the public surface under the host-projection override the census holds (category public, floor internal), because a worker's Give link carries it to checkout, and its semantic class stays internal; D-18, AL-2671: donations.payment_method and donor_pledges.payment_method closed on the missionary surface, because a missionary sees no card or bank type)", () => {
    const census = readCensus();

    const supplements: unknown[] = [];

    for (const ref of census.repository_supplements) {
      const supplement: unknown = JSON.parse(H.read(`${H.FP}/${ref.artifact}`));
      supplements.push(supplement);
    }

    const [first, second, third] = z
      .tuple([
        z.object({ column: supplementColumn }),
        z.object({ columns: z.array(supplementColumn) }),
        z.object({ columns: z.array(supplementColumn) }),
      ])
      .rest(z.unknown())
      .parse(supplements);

    const prior = [
      ...census.relations
        .filter((r) => r.disposition === "present")
        .flatMap((r) =>
          required(r.columns ?? undefined).map((c) => ({
            recordType: r.record_type,
            ...c,
          })),
        ),
      first.column,
      ...second.columns,
      ...third.columns,
    ];

    expect(prior).toHaveLength(176);
    const now = manifest().record_types;
    const mismatches: string[] = [];
    const departed: string[] = [];
    expect(gate.HOST_PROJECTION_FLOORS["missionaries.id"]).toEqual({
      category: "public",
      floor: "internal",
    });

    for (const c of prior) {
      const entry = now[c.recordType]?.[c.name];

      // Dropped later, with its rows: the gate then holds it absent from the
      // migrated schema too (an unclassified column fails UNCLASSIFIED).
      if (!entry) {
        continue;
      }

      const flags = Object.fromEntries(
        census.surfaces.map((s: string) => {
          const p = required(c.policies[s]);

          return [
            s,
            `${p.visible ? "v" : "-"}${p.editable ? "e" : "-"}${p.exportable ? "x" : "-"}`,
          ];
        }),
      );

      const departure = Object.entries(RULED_DEPARTURES).find(
        ([name]) => name === `${c.recordType}.${c.name}`,
      )?.[1];

      const want = {
        type: c.type,
        nullable:
          (c.recordType === "missionaries" && c.name === "tenant_id") ||
          (c.recordType === "profiles" && c.name === "user_id") ||
          (c.recordType === "donations" && c.name === "tenant_id")
            ? false
            : c.nullable,
        category: c.category,
        semantic_category: c.semantic_category,
        processor_identifier: c.processor_identifier,
        ...flags,
        ...departure,
      };

      if (departure) {
        departed.push(`${c.recordType}.${c.name}`);
      }

      const fields = new Map(Object.entries(entry));

      const got = {
        type: entry.type,
        nullable: entry.nullable,
        category: entry.category,
        semantic_category: entry.semantic_category ?? entry.category,
        processor_identifier: entry.processor_identifier === true,
        ...Object.fromEntries(
          census.surfaces.map((s: string) => [s, fields.get(s)]),
        ),
      };

      if (JSON.stringify(want) !== JSON.stringify(got)) {
        mismatches.push(`${c.recordType}.${c.name}`);
      }
    }

    expect(mismatches).toEqual([]);
    expect(departed).toEqual(Object.keys(RULED_DEPARTURES));
  });
});

describe("AL-2674 manifest: the gate fails on each kind of drift", () => {
  const schemaCases: [string, (m: Manifest, c: Catalog) => void, string][] = [
    [
      "a column with no manifest entry",
      (_m, c) => {
        c.columns.push({
          record_type: "donors",
          field_key: "new_col",
          type: "text",
          nullable: true,
          generated: null,
          default: null,
        });
      },
      "UNCLASSIFIED donors.new_col",
    ],
    [
      "a manifest entry with no column",
      (m, c) => {
        const column = droppable(m);
        c.columns = c.columns.filter(
          (x) => !(x.record_type === "donors" && x.field_key === column),
        );
        c.rows = c.rows.filter(
          (x) => !(x.record_type === "donors" && x.field_key === column),
        );
      },
      "STALE donors.",
    ],
    [
      "a changed column type",
      (_m, c) => {
        required(
          c.columns.find(
            (x) =>
              x.field_key === "title" && x.record_type === "member_care_goals",
          ),
        ).type = "character varying(200)";
      },
      "SHAPE member_care_goals.title:",
    ],
    [
      "a changed nullability",
      (_m, c) => {
        required(
          c.columns.find(
            (x) => x.field_key === "email" && x.record_type === "donors",
          ),
        ).nullable = false;
      },
      "SHAPE donors.email:",
    ],
    [
      "a generated column that is no longer generated",
      (_m, c) => {
        required(
          c.columns.find((x) => x.field_key === "email_normalized"),
        ).generated = null;
      },
      "SHAPE donors.email_normalized:",
    ],
    [
      "a pinned default that changed",
      (_m, c) => {
        required(
          c.columns.find((x) => x.field_key === "stripe_refund_ids"),
        ).default = null;
      },
      "SHAPE donations.stripe_refund_ids:",
    ],
    [
      "a classified table that is gone",
      (_m, c) => {
        c.relations = c.relations.filter((r) => r !== "member_care_goals");
        c.columns = c.columns.filter(
          (x) => x.record_type !== "member_care_goals",
        );
      },
      "MISSING_TABLE member_care_goals:",
    ],
    [
      "canonical receipts present",
      (_m, c) => {
        c.reserved_present.push("receipts");
      },
      "RESERVED public.receipts",
    ],
    [
      "a flag drifted in the database",
      (_m, c) => {
        required(
          c.rows.find(
            (x) =>
              x.field_key === "email_verified_at" && x.surface === "missionary",
          ),
        ).visible = true;
      },
      "ROW_DRIFT donors|email_verified_at|missionary|",
    ],
    [
      "a category drifted in the database (D-18, AL-2678: on party_id, as person_id is dropped)",
      (_m, c) => {
        required(
          c.rows.find(
            (x) => x.field_key === "party_id" && x.surface === "export",
          ),
        ).sensitivity_category = "security";
      },
      "ROW_DRIFT",
    ],
    [
      "a missing seed row (D-18, AL-2678: of donors.party_id, as person_id is dropped)",
      (_m, c) => {
        c.rows = c.rows.filter(
          (x) =>
            !(
              x.field_key === "party_id" &&
              x.record_type === "donors" &&
              x.surface === "export"
            ),
        );
      },
      "ROW_MISSING donors|party_id|export|",
    ],
    [
      "a tenant override row",
      (_m, c) => {
        c.rows.push({
          ...required(c.rows[0]),
          tenant_id: "00000000-0000-0000-0000-000000000001",
        });
      },
      "ROW_UNEXPECTED",
    ],
    [
      "rows for a reserved receipt record type",
      (_m, c) => {
        c.rows.push({
          record_type: "receipts",
          field_key: "id",
          surface: "mission_control",
          tenant_id: null,
          visible: true,
          editable: false,
          exportable: false,
          sensitivity_category: "internal",
        });
      },
      "ROW_UNEXPECTED receipts|id|mission_control|",
    ],
  ];

  it.each(schemaCases)(
    "against the database: %s",
    (_name, mutate, expected) => {
      const m = manifest();
      const c = catalogOf(m);
      mutate(m, c);
      const problems = gate.catalogProblems(m, c);
      expect(
        problems.some((p) => p.startsWith(expected)),
        problems.join("\n"),
      ).toBe(true);
    },
  );

  it("dropping a column passes once its entry and its rows are both removed", () => {
    const m = manifest();
    const c = catalogOf(m);
    const column = droppable(m);
    c.columns = c.columns.filter(
      (x) => !(x.record_type === "donors" && x.field_key === column),
    );
    c.rows = c.rows.filter(
      (x) => !(x.record_type === "donors" && x.field_key === column),
    );
    // The entry still names the column and still expects its five rows.
    expect(codes(gate.catalogProblems(m, c))).toEqual([
      `STALE donors.${column}:`,
      ...gate.SURFACES.map((s) => `ROW_MISSING donors|${column}|${s}|`),
    ]);
    m.record_types.donors = Object.fromEntries(
      Object.entries(required(m.record_types.donors)).filter(
        ([name]) => name !== column,
      ),
    );
    expect(gate.catalogProblems(m, c)).toEqual([]);
  });

  const manifestCases: [string, (m: Manifest) => void, string][] = [
    [
      "a surface renamed",
      (m) => {
        m.surfaces = [
          "mission_control",
          "donor",
          "missionary",
          "public",
          "exports",
        ];
      },
      "SURFACES",
    ],
    [
      "a category list changed",
      (m) => {
        m.categories.pop();
      },
      "CATEGORIES",
    ],
    [
      "an unknown category",
      (m) => {
        required(m.record_types.donors?.email).category = "secret";
      },
      "CATEGORY donors.email",
    ],
    [
      "a malformed flag",
      (m) => {
        required(m.record_types.donors?.email).donor = "vx-";
      },
      "FLAGS donors.email donor",
    ],
    [
      "a missing surface",
      (m) => {
        delete required(m.record_types.donors?.email).export;
      },
      "FLAGS donors.email export",
    ],
    [
      "a misspelled key",
      (m) => {
        Object.assign(required(m.record_types.donors?.email), {
          mision_control: "v--",
        });
      },
      "FIELD donors.email",
    ],
    [
      "a same-name category split",
      (m) => {
        required(m.record_types.profiles?.email).category = "internal";
      },
      "FLOOR profiles.email",
    ],
    [
      "a processor field not flagged",
      (m) => {
        delete required(m.record_types.donors?.stripe_customer_id)
          .processor_identifier;
      },
      "PROCESSOR donors.stripe_customer_id",
    ],
    [
      "a processor field made exportable",
      (m) => {
        required(m.record_types.donations?.stripe_charge_id).mission_control =
          "vex";
      },
      "PROCESSOR donations.stripe_charge_id",
    ],
    [
      "a processor field visible to donors",
      (m) => {
        required(m.record_types.donor_pledges?.stripe_subscription_id).donor =
          "v--";
      },
      "PROCESSOR donor_pledges.stripe_subscription_id",
    ],
    [
      "a non-processor field flagged",
      (m) => {
        required(m.record_types.donors?.email).processor_identifier = true;
      },
      "PROCESSOR donors.email",
    ],
    [
      "receipts classified",
      (m) => {
        m.record_types.receipts = {
          id: { ...required(m.record_types.donors).id },
        };
      },
      "RESERVED receipts",
    ],
    [
      "receipts no longer reserved",
      (m) => {
        delete m.reserved_record_types.receipts;
      },
      "RESERVED receipts",
    ],
    [
      "a pinned source with the wrong digest",
      (m) => {
        required(m.pinned_sources[0]).sha256 = "0".repeat(64);
      },
      "PINNED supabase/migrations/",
    ],
  ];

  it.each(manifestCases)("in the manifest: %s", (_name, mutate, expected) => {
    const m = manifest();
    mutate(m);
    const problems = gate.manifestProblems(m);
    expect(
      problems.some((p) => p.startsWith(expected)),
      problems.join("\n"),
    ).toBe(true);
  });

  it("an edited pinned migration fails the manifest check", () => {
    const root = mkdtempSync(path.join(os.tmpdir(), "acc-2674-pin-"));
    temps.push(root);

    for (const rel of [H.FP, H.MIG]) {
      cpSync(path.join(H.ROOT, rel), path.join(root, rel), { recursive: true });
    }

    const m = manifest();
    expect(gate.manifestProblems(m, { root })).toEqual([]);
    appendFileSync(
      path.join(root, required(m.pinned_sources[2]).path),
      "\n-- edited\n",
    );
    expect(codes(gate.manifestProblems(m, { root }))).toEqual([
      `PINNED ${required(m.pinned_sources[2]).path}`,
    ]);
  });

  it("reads one catalog snapshot, marked, naming the classified tables", () => {
    const sql = gate.catalogSql(manifest());
    expect(sql.startsWith("-- field-policy-manifest-gate:v1")).toBe(true);
    expect(sql).toContain("'donors'");
    expect(sql).toContain("'receipts'");
    expect(sql).toContain("from public.field_policies p");
  });

  it("refuses a database that is not local", () => {
    for (const url of [
      "postgresql://u@127.0.0.1:5432/d",
      "postgresql://u@localhost/d",
      "postgresql://u@[::1]:5432/d",
    ]) {
      expect(gate.isLocalDatabaseUrl(url), url).toBe(true);
    }

    for (const url of [
      "postgresql://u@db.example.supabase.co/d",
      "not a url",
      "",
    ]) {
      expect(gate.isLocalDatabaseUrl(url), url).toBe(false);
    }
  });
});

describe("AL-2671 FR-61: every public base table is accounted for", () => {
  const PROGRAM_TABLES = {
    classified: [
      "donation_intake_contacts",
      "donation_intake_lines",
      "donation_intake_requests",
      "gift_receipt_files",
      "payment_event_cases",
      "payment_observations",
      "payment_repair_cases",
      "staged_gift_holds",
    ],
    internal: [
      "donor_avatar_clears",
      "legal_entity_receipt_sequences",
      "signed_in_repeat_checks",
      "stripe_connect_events",
    ],
  };

  const WP5_COLUMNS = [
    ["posts", "ministry_assignment_id"],
    ["follows", "ministry_assignment_id"],
    ["follower_requests", "ministry_assignment_id"],
    ["missionary_tasks", "ministry_assignment_id"],
    ["account_claim_requests", "donor_email_revision_at_issue"],
  ] as const;

  const READ_OFF_MISSION_CONTROL = [
    "contribution_adjustments",
    "donor_activities",
    "donor_feed_preferences",
    "post_comments",
    "post_fires",
    "post_likes",
    "post_prayers",
    "staged_gift_allocations",
    "staged_gifts",
  ];

  const FR61_RECORD_TYPES = [
    ...PROGRAM_TABLES.classified,
    ...WP5_COLUMNS.map(([table]) => table),
    ...READ_OFF_MISSION_CONTROL,
  ];

  it("fails a public base table that is neither classified nor listed", () => {
    const m = manifest();
    const c = catalogOf(m);
    c.base_tables = [...z.array(z.string()).parse(c.base_tables), "tracer_new"];
    expect(gate.catalogProblems(m, c)).toEqual([
      expect.stringMatching(/^UNLISTED_TABLE tracer_new: /),
    ]);
    m.internal_unprojected_tables.tracer_new = "Test table.";
    expect(gate.manifestProblems(m)).toEqual([]);
    expect(gate.catalogProblems(m, c)).toEqual([]);
  });

  it("fails a listed table once it is taken off the list, and a classified one once its record type goes", () => {
    const m = manifest();
    const c = catalogOf(m);
    delete m.internal_unprojected_tables.legal_entity_receipt_sequences;
    delete m.record_types.donation_intake_contacts;
    expect(
      gate
        .catalogProblems(m, c)
        .filter((problem) => problem.startsWith("UNLISTED_TABLE ")),
    ).toEqual([
      expect.stringMatching(/^UNLISTED_TABLE donation_intake_contacts: /),
      expect.stringMatching(/^UNLISTED_TABLE legal_entity_receipt_sequences: /),
    ]);
  });

  it("fails a listed table that no longer exists", () => {
    const m = manifest();
    const c = catalogOf(m);
    m.internal_unprojected_tables.dropped_ledger = "Dropped last release.";
    expect(gate.manifestProblems(m)).toEqual([]);
    expect(gate.catalogProblems(m, c)).toEqual([
      expect.stringMatching(/^STALE_TABLE dropped_ledger: /),
    ]);
  });

  it.each<[string, unknown]>([
    ["missing", undefined],
    ["null", null],
    ["a string", "donors"],
    ["a list that holds another value", ["donors", 1]],
  ])("fails a catalog read whose base_tables is %s", (_name, value) => {
    const m = manifest();
    const c: Catalog = { ...catalogOf(m), base_tables: value };

    if (value === undefined) {
      delete c.base_tables;
    }

    expect(gate.catalogProblems(m, c)).toEqual([
      expect.stringMatching(
        /^UNLISTED_TABLE the catalog read gives no base_tables list /,
      ),
    ]);
  });

  it.each([
    ["a record type", "donors"],
    ["a derived record type", "crm_report_groups"],
    ["a reserved record type", "gift_receipt_records"],
  ])("fails a listed table that is also %s", (_name, table) => {
    const m = manifest();
    m.internal_unprojected_tables[table] = "Listed twice.";
    expect(gate.manifestProblems(m)).toEqual([
      expect.stringMatching(new RegExp(`^INTERNAL_TABLE ${table} is also `)),
    ]);
  });

  it.each<[string, unknown]>([
    ["empty", ""],
    ["blank", " \n\t"],
    ["null", null],
    ["not text", { reason: "Internal." }],
  ])("fails a listed table whose reason is %s", (_name, reason) => {
    const m = manifest();
    Object.assign(m.internal_unprojected_tables, { tenants: reason });
    expect(gate.manifestProblems(m)).toEqual([
      "INTERNAL_TABLE tenants needs a reason",
    ]);
  });

  it.each<[string, unknown]>([
    ["missing", undefined],
    ["a list", ["tenants"]],
  ])("fails a manifest whose list is %s", (_name, value) => {
    const m = manifest();
    Object.assign(m, { internal_unprojected_tables: value });
    expect(gate.manifestProblems(m)).toContainEqual(
      expect.stringMatching(/^INTERNAL_TABLE internal_unprojected_tables /),
    );
  });

  it("fails a listed name that is no table name", () => {
    const m = manifest();
    m.internal_unprojected_tables["public.tenants"] = "Qualified name.";
    expect(gate.manifestProblems(m)).toEqual([
      'NAME internal table "public.tenants"',
    ]);
  });

  it("decides each of the twelve tables the program added, and classifies the columns WP5 added", () => {
    const m = manifest();

    for (const table of PROGRAM_TABLES.classified) {
      expect(m.record_types, table).toHaveProperty(table);
    }

    for (const table of PROGRAM_TABLES.internal) {
      expect(m.internal_unprojected_tables, table).toHaveProperty(table);
    }

    for (const [table, column] of WP5_COLUMNS) {
      expect(m.record_types[table], table).toHaveProperty(column);
    }

    expect(m.internal_unprojected_tables.tenants).toContain("D-110");
  });

  it("opens no field of the tables it classifies on any surface", () => {
    const m = manifest();

    const rows = gate
      .expectedFieldPolicyRows(m)
      .filter((row) => FR61_RECORD_TYPES.includes(row.record_type));

    expect(new Set(rows.map((row) => row.record_type))).toEqual(
      new Set(FR61_RECORD_TYPES),
    );
    expect(
      rows.filter((row) => row.visible || row.editable || row.exportable),
    ).toEqual([]);
  });
});

describe("AL-2680 WP7 part 4b: the ANON_READ check fails closed", () => {
  const anonProblems = (m: Manifest, c: Catalog) =>
    gate.catalogProblems(m, c).filter((p) => p.startsWith("ANON_READ "));

  const currencyColumns = (m: Manifest) =>
    Object.keys(m.record_types.currency_metadata ?? {}).map((field_key) => ({
      record_type: "currency_metadata",
      field_key,
    }));

  it("passes when anon reads only currency_metadata, each column exactly v-- on the public surface", () => {
    const m = manifest();
    const anon = currencyColumns(m);
    expect(anon).toHaveLength(6);
    expect(anonProblems(m, { ...catalogOf(m), anon_readable: anon })).toEqual(
      [],
    );
  });

  it.each<[string, unknown]>([
    ["missing", undefined],
    ["null", null],
    ["a string", "currency_metadata.code"],
    ["an object", { record_type: "currency_metadata", field_key: "code" }],
    ["a number", 0],
  ])("fails a catalog read whose anon_readable is %s", (_name, value) => {
    const m = manifest();
    const c: Catalog = { ...catalogOf(m), anon_readable: value };

    if (value === undefined) {
      delete c.anon_readable;
    }

    expect(anonProblems(m, c)).toEqual([
      expect.stringMatching(
        /^ANON_READ the catalog read gives no anon_readable list /,
      ),
    ]);
  });

  it.each(["v-x", "ve-", "vex"])(
    "fails a column anon may read whose public flags are %s, not exactly v--",
    (flags) => {
      const m = manifest();
      required(m.record_types.currency_metadata?.code).public = flags;
      expect(
        anonProblems(m, { ...catalogOf(m), anon_readable: currencyColumns(m) }),
      ).toEqual([
        expect.stringMatching(/^ANON_READ currency_metadata\.code: /),
      ]);
    },
  );

  it("fails a grant of a committed column the manifest shows on the public surface but exports (missionaries.bio, v-x)", () => {
    const m = manifest();
    expect(required(m.record_types.missionaries?.bio).public).toBe("v-x");
    expect(
      anonProblems(m, {
        ...catalogOf(m),
        anon_readable: [{ record_type: "missionaries", field_key: "bio" }],
      }),
    ).toEqual([expect.stringMatching(/^ANON_READ missionaries\.bio: /)]);
  });
});

describe("AL-2674 manifest: documentation", () => {
  it("the README describes the manifest as the classification of record and how to add and drop a column", () => {
    const readme = readFileSync(path.join(H.ROOT, H.FP, "README.md"), "utf-8");

    for (const term of [
      "manifest.json",
      "Adding a column",
      "Dropping a column",
      "field_policies",
      "UNCLASSIFIED",
      "UNLISTED_TABLE",
      "internal_unprojected_tables",
      "STALE",
      "historical",
    ]) {
      expect(readme, term).toContain(term);
    }
  });
});
