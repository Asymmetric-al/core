/**
 * #2708: a known-defects entry explains one specific failing select and
 * nothing else. Pure: no stack.
 */
import path from "node:path";

import { describe, expect, it } from "vitest";

import { inventorySelects } from "../../integration/api-contract/select-inventory";
import type { SelectSite } from "../../integration/api-contract/select-inventory";

import { KNOWN_SELECT_DEFECTS } from "../../integration/api-contract/known-defects";
import type { KnownSelectDefect } from "../../integration/api-contract/known-defects";
import {
  compactSelect,
  triageFailures,
  verifySessionSelects,
} from "../../integration/api-contract/select-failures";
import type { SelectFailure } from "../../integration/api-contract/select-failures";
import { SESSION_READ_SELECTS } from "../../integration/api-contract/session-read-selects";
import type { SessionReadSelect } from "../../integration/api-contract/session-read-selects";

const FILE = "packages/api/src/admin/comments/comment.ts";

let scanned: SelectSite[] | null = null;

function apiSelects(): SelectSite[] {
  scanned ??= inventorySelects({
    repoRoot: path.resolve(import.meta.dirname, "../../.."),
    roots: ["packages/api/src"],
  });

  return scanned;
}

const PGRST200_MESSAGE =
  "Could not find a relationship between 'post_comments' and 'profiles' in the schema cache";

const failure = (
  line: number,
  select: string,
  code = "PGRST200",
  message = PGRST200_MESSAGE,
): SelectFailure => ({
  sites: [
    {
      file: FILE,
      line,
      schema: null,
      table: "post_comments",
      select,
      returning: false,
    },
  ],
  code,
  message,
  details: "",
});

const authorEmbed = failure(
  58,
  "*, author:profiles!user_id(id, first_name, last_name, avatar_url, full_name)",
);

/** The tenant check's select in the same file, on the same table. */
const tenantCheck = failure(
  29,
  "*, post:posts!post_id(tenant_id)",
  "PGRST200",
  "Could not find a relationship between 'post_comments' and 'posts' in the schema cache",
);

const entry: KnownSelectDefect = {
  file: FILE,
  table: "post_comments",
  code: "PGRST200",
  match: "profiles!user_id",
  message: "between 'post_comments' and 'profiles'",
  defect: "the author embed names a relationship that does not exist",
};

/** The same author-embed select, failing for another reason with the same code. */
const authorEmbedOtherEmbed = failure(
  58,
  "*, author:profiles!user_id(id, first_name, last_name, avatar_url, full_name)",
  "PGRST200",
  "Could not find a relationship between 'post_comments' and 'posts' in the schema cache",
);

/** The same author-embed select, failing with another code. */
const authorEmbedMissingColumn = failure(
  58,
  "*, author:profiles!user_id(id, first_name, last_name, avatar_url, full_name)",
  "42703",
  "column profiles_1.full_name does not exist",
);

/** A second select in the file with the same broken embed. */
const sameEmbedElsewhere = failure(70, "id, author:profiles!user_id(id)");

describe("triageFailures", () => {
  it("reports the failure an entry names as known", () => {
    const triage = triageFailures([authorEmbed], [entry]);
    expect(triage.unexpected).toEqual([]);
    expect(triage.known).toEqual([{ entry, failure: authorEmbed }]);
    expect(triage.stale).toEqual([]);
    expect(triage.ambiguous).toEqual([]);
  });

  it("does not let an entry mask another failing select in the same file and table", () => {
    const triage = triageFailures([authorEmbed, tenantCheck], [entry]);
    expect(triage.unexpected).toEqual([tenantCheck]);
    expect(triage.known.map((k) => k.failure)).toEqual([authorEmbed]);
  });

  it("does not let an entry absorb a different failure of the same select", () => {
    // Same file, table, select and code; PostgREST now names another embed.
    const otherMessage = triageFailures([authorEmbedOtherEmbed], [entry]);
    expect(otherMessage.unexpected).toEqual([authorEmbedOtherEmbed]);
    expect(otherMessage.known).toEqual([]);
    expect(otherMessage.stale).toEqual([entry]);
    // Same select, another code.
    const otherCode = triageFailures([authorEmbedMissingColumn], [entry]);
    expect(otherCode.unexpected).toEqual([authorEmbedMissingColumn]);
    expect(otherCode.known).toEqual([]);
  });

  it("matches the required text against the PostgREST message as well", () => {
    const byMessage = {
      ...entry,
      match: "between 'post_comments' and 'posts'",
      message: "between 'post_comments' and 'posts'",
    };

    const triage = triageFailures([tenantCheck], [byMessage]);
    expect(triage.known.map((k) => k.failure)).toEqual([tenantCheck]);
  });

  it("fails an entry that matches more than one distinct select", () => {
    const broad = { ...entry, match: "post_comments" };
    const triage = triageFailures([authorEmbed, sameEmbedElsewhere], [broad]);
    expect(triage.ambiguous).toEqual([
      { entry: broad, failures: [authorEmbed, sameEmbedElsewhere] },
    ]);
    expect(triage.known).toEqual([]);
  });

  it("reports an entry that no longer fails as stale", () => {
    expect(triageFailures([], [entry]).stale).toEqual([entry]);
  });

  it("requires every entry to name its select and the message it excuses", () => {
    for (const known of KNOWN_SELECT_DEFECTS) {
      expect(known.match.trim().length, known.file).toBeGreaterThan(3);
      expect(known.code.trim(), known.file).not.toBe("");
      expect(known.message.trim().length, known.file).toBeGreaterThan(3);
    }
  });
});

describe("verifySessionSelects", () => {
  const tbl = "ministry_profile_revisions";

  const denied = (line: number, select: string): SelectFailure => ({
    ...failure(line, select, "42501", `permission denied for table ${tbl}`),
    sites: [
      { file: FILE, line, schema: null, table: tbl, select, returning: false },
    ],
  });

  const rev = denied(44, "id, story, tagline");

  const item: SessionReadSelect = {
    file: FILE,
    table: tbl,
    match: "story, tagline",
    reason: "Session client read; service_role has no privilege.",
  };

  it("handles listed 42501, stale passes, unlisted 42501, phantom columns, and broad matches", async () => {
    const ok = async () => null;
    const run = verifySessionSelects;
    await expect(run([rev], [item], ok)).resolves.toEqual({
      failures: [],
      verified: [rev.sites],
      stale: [],
      ambiguous: [],
    });
    expect((await run([], [item], ok)).stale).toHaveLength(1);
    expect((await run([rev], [], ok)).failures).toEqual([rev]);

    const bad = {
      code: "42703",
      message: "column nope does not exist",
      details: "",
    };

    expect((await run([rev], [item], async () => bad)).failures).toEqual([
      { sites: rev.sites, ...bad },
    ]);
    const two = [rev, denied(99, "id, story")];
    const amb = await run(two, [{ ...item, match: "story" }], ok);
    expect(amb.ambiguous).toHaveLength(1);
    expect(amb.verified).toEqual([]);
  });

  it("lets an entry name a whole select that is part of a longer one", async () => {
    const count = denied(70, " id ");
    const long = denied(44, "id, story, tagline");
    const ok = async () => null;

    const run = await verifySessionSelects(
      [long, count],
      [item, { ...item, match: "id", whole: true }],
      ok,
    );

    expect(run).toEqual({
      failures: [],
      verified: [long.sites, count.sites],
      stale: [],
      ambiguous: [],
    });

    const alone = await verifySessionSelects(
      [long],
      [{ ...item, match: "id", whole: true }],
      ok,
    );

    expect(alone.failures).toEqual([long]);
    expect(alone.stale).toHaveLength(1);
  });

  it("requires every session-read entry to name its select and why", () => {
    for (const s of SESSION_READ_SELECTS) {
      expect(s.match.trim().length, s.file).toBeGreaterThan(s.whole ? 0 : 3);
      expect(s.reason.trim().length, s.file).toBeGreaterThan(10);
    }
  });

  it("explains each distinct select of packages/api/src with exactly one entry", async () => {
    const groups = new Map<string, SelectFailure["sites"]>();

    for (const site of apiSelects()) {
      const { table, select } = site;

      if (table && select) {
        const key = [site.schema ?? "", table, compactSelect(select)].join("|");
        const resolved = { ...site, table, select };
        groups.set(key, [...(groups.get(key) ?? []), resolved]);
      }
    }

    const refused = [...groups.values()].map((sites) => ({
      sites,
      code: "42501",
      message: "permission denied",
      details: "",
    }));

    const ok = async () => null;

    const answers = await Promise.all(
      SESSION_READ_SELECTS.map((read) =>
        verifySessionSelects(refused, [read], ok),
      ),
    );

    const listed = new Set(answers.flatMap(({ verified }) => verified));

    const run = await verifySessionSelects(
      refused.filter(({ sites }) => listed.has(sites)),
      SESSION_READ_SELECTS,
      ok,
    );

    expect(run).toMatchObject({ failures: [], stale: [], ambiguous: [] });
  });

  it("R4: checks editor releases, reach, pictures on moving pages and the list's separate release on the caller's session", () => {
    const editor = "packages/api/src/cms/publish/reads.ts";
    const lists = "packages/api/src/cms/publish/page-publication.ts";
    const reads = apiSelects().filter((site) => site.file === editor);

    expect(reads).toHaveLength(6);
    expect(reads).toContainEqual(
      expect.objectContaining({ table: "publication_reach_defaults" }),
    );
    expect(
      reads
        .filter((site) => site.table === "site_release_heads")
        .map((site) => site.select),
    ).toContainEqual(
      expect.stringContaining(
        "release:site_releases!site_release_heads_release_fkey(",
      ),
    );

    for (const select of [
      "doc_id, release_id, path",
      "status, path, withdrawal_cause",
      "doc_id, menu_purpose",
    ]) {
      expect(reads).toContainEqual(
        expect.objectContaining({ table: "site_release_heads", select }),
      );
      expect(SESSION_READ_SELECTS).toContainEqual(
        expect.objectContaining({
          file: editor,
          table: "site_release_heads",
          match: select,
          whole: true,
        }),
      );
    }

    expect(reads).toContainEqual(
      expect.objectContaining({
        table: "media_uses",
        select: "release_id, asset_id",
      }),
    );
    expect(
      SESSION_READ_SELECTS.filter((site) => site.file === editor)
        .map((site) => site.table)
        .toSorted(),
    ).toEqual([
      "media_uses",
      "publication_reach_defaults",
      "site_release_heads",
      "site_release_heads",
      "site_release_heads",
      "site_release_heads",
    ]);
    expect(SESSION_READ_SELECTS).toContainEqual(
      expect.objectContaining({ file: lists, table: "site_releases" }),
    );
  });

  it("sweeps the CRM person-record organization legal name read on the caller's session", () => {
    const file = "packages/api/src/admin/crm/detail/person-record.ts";

    const orgReads = apiSelects().filter(
      (site) => site.file === file && site.table === "org_profiles",
    );

    expect(orgReads).toHaveLength(1);
    expect(orgReads[0]?.select).toBe("legal_name");
    expect(SESSION_READ_SELECTS).toContainEqual(
      expect.objectContaining({
        file,
        table: "org_profiles",
        match: "legal_name",
        whole: true,
      }),
    );
  });
});
