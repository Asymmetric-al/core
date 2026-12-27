/**
 * #2254 criterion 9 (spec r1 In 3/In 4): the field-policy gate against the
 * spec's oracle database (171 live + v1 column + the 10 In 4 rows + #2256's
 * 10 v3 person_id rows), then mutation-proven: one flag, the v2 classification
 * removed and edited migration bytes each fail; v1's source binding still bites.
 *
 * Rewritten by AL-2674 (WP1, plan 7.1; audit NR-19). The census's dated
 * capture of the hosted schema is replaced by the classification manifest
 * docs/security/field-policies/manifest.json, so the census script and its
 * supplement chain no longer exist to run. The oracle is unchanged and still
 * independent of the gate: it is built from the approved AL-491 census, the v1
 * supplement, the In 4 table and #2256's rows. Each mutation maps to its
 * manifest equivalent: the v2 artifact's flag becomes the manifest entry's
 * flag, a dropped v2 supplement becomes the v2 entries removed, and edited
 * migration bytes fail the manifest's pinned-source check. The gate's
 * functions are driven directly (no fake psql), on a temp copy of the files
 * it reads; the real-stack suites run the script itself.
 *
 * Amended by AL-2674 council round 1 (F1): a later package may add or drop a
 * classified column by the field-policy README, so the gate is run on the
 * columns the manifest and the oracle both still have (`align`). Today they
 * are the same 176 columns, so nothing is dropped from either side; the
 * oracle's own 176 columns and 880 rows stay pinned, and every mutation still
 * fails. A change to an oracle column's classification still fails here.
 * AL-2677: this historical oracle contains physical columns only. The live
 * manifest gate separately compares every derived field's five policy rows.
 */
import {
  appendFileSync,
  cpSync,
  mkdtempSync,
  readFileSync,
  rmSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import * as gate from "../../../../scripts/verify/field-policy-census.mjs";

import { afterAll, describe, expect, it } from "vitest";

import { FP, MIGRATIONS, NEW_ROWS, ROOT, migrationFile } from "./harness";
import { NEW_ROWS as V3_ROWS } from "../issue-2256/harness";

const policy = z.looseObject({
  visible: z.boolean(),
  editable: z.boolean(),
  exportable: z.boolean(),
});

const sourceColumn = z.looseObject({
  name: z.string(),
  type: z.string(),
  nullable: z.boolean(),
  category: z.string(),
  policies: z.record(z.string(), policy),
});

const censusSource = z.looseObject({
  surfaces: z.array(z.string()),
  relations: z.array(
    z.looseObject({
      record_type: z.string(),
      disposition: z.string(),
      columns: z.array(z.unknown()),
    }),
  ),
});

const manifestSource = z.looseObject({
  record_types: z.record(z.string(), z.record(z.string(), z.looseObject({}))),
  derived_record_types: z.record(
    z.string(),
    z.record(z.string(), z.looseObject({})),
  ),
  internal_unprojected_tables: z.record(z.string(), z.string()),
});

type Manifest = z.infer<typeof manifestSource>;

type PolicyRow = Pick<(typeof NEW_ROWS)[number], "record_type" | "field_key">;

type Catalog = ReturnType<typeof oracle>;

const temps: string[] = [];

afterAll(() =>
  temps.forEach((d) => rmSync(d, { recursive: true, force: true })),
);

function readSource<T>(file: string, schema: z.ZodType<T>) {
  const source: unknown = JSON.parse(readFileSync(file, "utf-8"));

  return schema.parse(source);
}

const isWorkerId = (r: PolicyRow) =>
  r.record_type === "missionaries" && r.field_key === "id";

const isWorkerSocialLinks = (r: PolicyRow) =>
  r.record_type === "missionaries" && r.field_key === "social_links";

const isWorkerPaymentMethod = (r: PolicyRow & { surface: string }) =>
  (r.record_type === "donations" || r.record_type === "donor_pledges") &&
  r.field_key === "payment_method" &&
  r.surface === "missionary";

/** Oracle DB: live columns + v1 column + In 4 rows + #2256 v3 rows, with the spec's column shapes. */
function oracle() {
  const census = readSource(
    path.join(ROOT, FP, "census-v1.json"),
    censusSource,
  );

  const v1 = readSource(
    path.join(ROOT, FP, "repository-supplement-v1.json"),
    z.looseObject({
      column: sourceColumn.extend({ recordType: z.string() }),
    }),
  ).column;

  const live = census.relations
    .filter((r) => r.disposition === "present")
    .flatMap((r) =>
      z
        .array(sourceColumn)
        .parse(r.columns)
        .map((c) => ({ recordType: r.record_type, ...c })),
    );

  const rows = [
    ...[...live, v1].flatMap((c) =>
      census.surfaces.map((surface) => {
        const flags = c.policies[surface];

        if (!flags) {
          throw new TypeError(
            `Missing ${c.recordType}.${c.name} policy for ${surface}`,
          );
        }

        return {
          record_type: c.recordType,
          field_key: c.name,
          surface,
          tenant_id: null,
          ...flags,
          sensitivity_category: c.category,
        };
      }),
    ),
    ...[...NEW_ROWS, ...V3_ROWS].map((r) => ({ ...r })),
  ].map((r) => {
    if (isWorkerId(r)) {
      return {
        ...r,
        visible: r.visible || r.surface === "public",
        sensitivity_category: "public",
      };
    }

    if (isWorkerPaymentMethod(r)) {
      return { ...r, visible: false };
    }

    if (isWorkerSocialLinks(r)) {
      return {
        ...r,
        visible: r.surface === "mission_control" || r.surface === "missionary",
        editable: r.surface === "mission_control" || r.surface === "missionary",
        exportable: false,
        sensitivity_category: "contact",
      };
    }

    return r;
  });

  const column = (
    record_type: string,
    field_key: string,
    type: string,
    nullable: boolean,
    generated: string | null = null,
    defaultValue: string | null = null,
  ) => ({
    record_type,
    field_key,
    type,
    nullable,
    generated,
    default: defaultValue,
  });

  const columns = [
    ...live.map((c) =>
      column(
        c.recordType,
        c.name,
        c.type,
        (c.recordType === "missionaries" && c.name === "tenant_id") ||
          (c.recordType === "profiles" && c.name === "user_id") ||
          (c.recordType === "donations" && c.name === "tenant_id")
          ? false
          : c.nullable,
      ),
    ),
    column(
      "donations",
      "stripe_refund_ids",
      "text[]",
      false,
      null,
      "'{}'::text[]",
    ),
    // In 1: the generated normalized email and the nullable verification time.
    column(
      "donors",
      "email_normalized",
      "text",
      true,
      "normalize_email(email)",
    ),
    column("donors", "email_verified_at", "timestamp with time zone", true),
    // #2256: the two inert person_id seams.
    column("missionaries", "person_id", "uuid", true),
    column("profiles", "person_id", "uuid", true),
  ];

  const relations = [...new Set(columns.map((c) => c.record_type))].sort();

  return {
    relations,
    base_tables: relations,
    columns,
    reserved_present: [],
    rows,
    anon_readable: [],
  };
}

type Mutate = (dir: string, m: Manifest, db: Catalog) => void;

/** Keeps, on both sides, only the columns both the manifest and the oracle classify. */
function align(m: Manifest, db: Catalog) {
  m.derived_record_types = {};
  m.internal_unprojected_tables = {};
  const key = (t: string, c: string) => `${t}.${c}`;

  const inOracle = new Set(
    db.columns.map((c) => key(c.record_type, c.field_key)),
  );

  m.record_types = Object.fromEntries(
    Object.entries(m.record_types).flatMap(([t, columns]) => {
      const shared = Object.entries(columns).filter(([c]) =>
        inOracle.has(key(t, c)),
      );

      return shared.length ? [[t, Object.fromEntries(shared)] as const] : [];
    }),
  );

  const inManifest = new Set(
    Object.entries(m.record_types).flatMap(([t, columns]) =>
      Object.keys(columns).map((c) => key(t, c)),
    ),
  );

  db.columns = db.columns.filter((c) =>
    inManifest.has(key(c.record_type, c.field_key)),
  );
  db.rows = db.rows.filter((r) =>
    inManifest.has(key(r.record_type, r.field_key)),
  );
  db.relations = [...new Set(db.columns.map((c) => c.record_type))].sort();
  db.base_tables = db.relations;
}

/** Runs the gate's checks on a temp copy of the files it reads. */
function runGate(mutate: Mutate = () => {}) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "acc-2254-gate-"));
  temps.push(dir);

  for (const rel of [FP, MIGRATIONS]) {
    cpSync(path.join(ROOT, rel), path.join(dir, rel), { recursive: true });
  }

  const manifest = manifestSource.parse(
    structuredClone(gate.loadManifest(ROOT)),
  );

  const db = oracle();
  align(manifest, db);
  mutate(dir, manifest, db);

  const problems = z.array(z.string());

  return [
    ...problems.parse(gate.manifestProblems(manifest, { root: dir })),
    ...problems.parse(gate.catalogProblems(manifest, db)),
  ];
}

describe("#2254 criterion 9: field-policy gate", () => {
  it("passes on the In 4 oracle: 176 columns and 880 rows (D-18, AL-2678: the oracle's profiles.user_id is NOT NULL, as W5-R3 made it, beside missionaries.tenant_id; D-18, AL-2681: and donations.tenant_id, as W8-R16 made it; D-18, AL-2680: and missionaries.id is category public and visible on the public surface, as the WP7 4e go made it for a public page's Give link, its other flags as the census recorded them; D-18, AL-2671: and payment_method of donations and donor_pledges is closed on the missionary surface)", () => {
    const db = oracle();
    expect(db.columns).toHaveLength(176);
    expect(db.rows).toHaveLength(880);
    expect(
      db.rows
        .filter(isWorkerId)
        .map((r) => [
          r.surface,
          r.visible,
          r.editable,
          r.exportable,
          r.sensitivity_category,
        ]),
    ).toEqual([
      ["mission_control", true, true, false, "public"],
      ["donor", false, false, false, "public"],
      ["missionary", false, false, false, "public"],
      ["public", true, false, false, "public"],
      ["export", false, false, false, "public"],
    ]);
    expect(runGate()).toEqual([]);
  });

  it.each<[string, Mutate, string]>([
    [
      "one database flag flipped",
      (_d, _m, db) => {
        const row = db.rows.find(
          (r) =>
            r.field_key === "email_verified_at" && r.surface === "missionary",
        );

        if (!row) {
          throw new Error("Missing missionary email_verified_at policy");
        }

        row.visible = true;
      },
      "ROW_DRIFT donors|email_verified_at|missionary|",
    ],
    [
      "one v2 manifest flag flipped",
      (_d, m) => {
        const field = m.record_types.donors?.email_normalized;

        if (!field) {
          throw new Error("Missing email_normalized classification");
        }

        field.mission_control = "v-x";
      },
      "ROW_DRIFT donors|email_normalized|mission_control|",
    ],
    [
      "the v2 classification removed from the manifest",
      (_d, m) => {
        const donors = m.record_types.donors;

        if (!donors) {
          throw new Error("Missing donors classification");
        }

        delete donors.email_normalized;
        delete donors.email_verified_at;
      },
      "UNCLASSIFIED donors.email_normalized",
    ],
    [
      "new migration bytes edited (hash mismatch)",
      (dir) =>
        appendFileSync(
          path.join(dir, MIGRATIONS, migrationFile()),
          "\n-- edited\n",
        ),
      `PINNED ${MIGRATIONS}/${migrationFile()} changed`,
    ],
    [
      "v1 source bytes edited (v1 check kept)",
      (dir) =>
        appendFileSync(
          path.join(
            dir,
            MIGRATIONS,
            "20260702090000_donation_stripe_refund_ids.sql",
          ),
          "\n-- edited\n",
        ),
      `PINNED ${MIGRATIONS}/20260702090000_donation_stripe_refund_ids.sql changed`,
    ],
    [
      "an extra uncensused donors column",
      (_d, _m, db) => {
        db.columns.push({
          record_type: "donors",
          field_key: "uncensused_2254",
          type: "text",
          nullable: true,
          generated: null,
          default: null,
        });
      },
      "UNCLASSIFIED donors.uncensused_2254",
    ],
  ])("fails when %s", (_name, mutate, expected) => {
    expect(runGate(), "clean baseline must pass first").toEqual([]);
    const problems = runGate(mutate);
    expect(
      problems.some((p) => p.startsWith(expected)),
      problems.join("\n"),
    ).toBe(true);
  });
});
