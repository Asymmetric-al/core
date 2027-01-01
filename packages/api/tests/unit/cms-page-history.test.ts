import { randomUUID } from "node:crypto";
import { loadWithLimits } from "../fixtures/cms-capacity";
import { describe, expect, it, vi } from "vitest";

import {
  readPageReleases,
  readPruningProtection,
} from "../../src/cms/publish/page-history";
import { defined } from "../fixtures/defined";
import {
  createFakeSupabaseClient,
  postgrestRequestUrl,
} from "../fixtures/fake-supabase-client";
import { strictTableClient } from "../fixtures/strict-table-client";

import type { JsonObject } from "@asym/database/types";

const scope = {
  tenantId: randomUUID(),
  siteId: randomUUID(),
  pageId: randomUUID(),
};

const version = randomUUID();
const otherVersion = randomUUID();
const live = randomUUID();
const earlier = "2020-04-05T12:15:00.010Z";
const later = "2020-04-05T12:15:00.011Z";

const editor = randomUUID();

function historyClient({
  savedAt = earlier,
  releasedAt = later,
  headId = live,
  failure = "",
  reads = [],
  otherPublishedAt = new Date().toISOString(),
  staff = true,
}: {
  savedAt?: string | null;
  releasedAt?: string;
  headId?: string;
  failure?: string;
  reads?: string[];
  otherPublishedAt?: string;
  staff?: boolean;
} = {}) {
  const page = {
    tenant_id: scope.tenantId,
    site_id: scope.siteId,
    doc_id: scope.pageId,
    doc_kind: "page",
    locale: "en",
  };

  const release = {
    ...page,
    id: live,
    doc_version_id: version,
    doc_updated_at: savedAt,
    published_at: releasedAt,
  };

  const head = { ...page, status: "live", release_id: headId };

  const db = strictTableClient<JsonObject>(
    {
      tenant_member_directory: [
        {
          user_id: staff ? editor : randomUUID(),
          role: "staff",
          display_name: "Member",
          membership_id: randomUUID(),
        },
        {
          user_id: editor,
          role: "donor",
          display_name: "Member",
          membership_id: randomUUID(),
        },
      ],
      site_release_heads: [
        head,
        { ...head, tenant_id: randomUUID(), release_id: randomUUID() },
      ],
      site_releases: [
        release,
        {
          ...release,
          id: randomUUID(),
          doc_version_id: otherVersion,
          published_at: otherPublishedAt,
        },
        {
          ...release,
          id: randomUUID(),
          tenant_id: randomUUID(),
          doc_updated_at: later,
        },
        {
          ...release,
          id: randomUUID(),
          site_id: randomUUID(),
          doc_updated_at: later,
        },
        {
          ...release,
          id: randomUUID(),
          doc_id: randomUUID(),
          doc_updated_at: later,
        },
      ],
    },
    { cap: 1 },
  );

  const client = createFakeSupabaseClient(async (input) => {
    const { pathname, searchParams } = postgrestRequestUrl(input);
    const table = defined(pathname.split("/").at(-1));

    reads.push(table);

    if (table === failure) {
      return Response.json({ message: "Read failed" }, { status: 403 });
    }

    const query = db.from(table).select(defined(searchParams.get("select")));

    for (const [column, filter] of searchParams) {
      if (filter.startsWith("eq.")) {
        query.eq(column, filter.slice(3));
      }
    }

    if (table === "site_releases" || table === "tenant_member_directory") {
      const offset = Number(searchParams.get("offset"));

      query
        .order(table === "site_releases" ? "id" : "membership_id")
        .range(offset, offset + Number(defined(searchParams.get("limit"))) - 1);
    }

    return Response.json((await query).data);
  });

  return client;
}

function history(options?: Parameters<typeof historyClient>[0]) {
  return readPageReleases(historyClient(options), scope);
}

describe("Publication labels for a saved page version", () => {
  it("keeps an old live release and a recent release protected, without labelling later text on the same rolling version", async () => {
    const result = defined(await history());

    expect(result.protectedVersions).toEqual(new Set([version, otherVersion]));
    expect(result.labelsFor(version, new Date(earlier))).toEqual({
      published: true,
      live: true,
    });
    expect(result.labelsFor(version, new Date(later))).toEqual({
      published: false,
      live: false,
    });
    expect(result.labelsFor(otherVersion, new Date(earlier))).toEqual({
      published: true,
      live: false,
    });
  });

  it("protects a calendar month of releases when the profile is lowered and always keeps the live version", async ({
    onTestFinished,
  }) => {
    const { readPageReleases: read } = await loadWithLimits(
      [["history.publishedMonths", 1]],
      () => import("../../src/cms/publish/page-history"),
    );

    vi.useFakeTimers();
    onTestFinished(() => {
      vi.useRealTimers();
    });
    vi.setSystemTime(new Date("2026-03-15T12:00:00Z"));

    const protectedAt = async (otherPublishedAt: string) =>
      (await read(historyClient({ otherPublishedAt }), scope))
        ?.protectedVersions;

    await expect(protectedAt("2026-02-15T12:00:00Z")).resolves.toEqual(
      new Set([version, otherVersion]),
    );
    await expect(protectedAt("2026-02-15T11:59:59Z")).resolves.toEqual(
      new Set([version]),
    );
  });

  it("uses publication time only when an older release has no saved time", async () => {
    const result = defined(
      await history({ savedAt: null, releasedAt: earlier }),
    );

    expect(result.labelsFor(version, new Date(earlier))).toEqual({
      published: true,
      live: true,
    });
    expect(result.labelsFor(version, new Date(later))).toEqual({
      published: false,
      live: false,
    });
  });

  it("withholds the cleanup list if a live release is missing, unreadable or has an invalid saved time", async () => {
    await expect(history({ headId: randomUUID() })).resolves.toBeNull();
    await expect(
      history({ failure: "site_release_heads" }),
    ).resolves.toBeNull();
    await expect(history({ savedAt: "unknown" })).resolves.toBeNull();
    await expect(history({ failure: "site_releases" })).rejects.toThrow(
      "Incomplete page history",
    );
  });
});

describe("History cleanup after a deliberate save", () => {
  it("withholds cleanup when the published retention period is broken", async () => {
    const { readPruningProtection: read } = await loadWithLimits(
      [["history.publishedMonths", 0]],
      () => import("../../src/cms/publish/page-history"),
    );

    await expect(read(historyClient(), scope, editor)).resolves.toBeNull();
  });

  it("checks current staff access after reading every page of releases", async () => {
    const reads: string[] = [];

    const protectedVersions = await readPruningProtection(
      historyClient({ reads }),
      scope,
      editor,
    );

    expect(protectedVersions).toEqual(new Set([version, otherVersion]));
    expect(reads.filter((table) => table === "site_releases")).toHaveLength(3);
    expect(reads.indexOf("tenant_member_directory")).toBeGreaterThan(
      reads.lastIndexOf("site_releases"),
    );
  });

  it("gives no cleanup permission without a complete release list and current staff membership", async () => {
    await expect(
      readPruningProtection(historyClient({ staff: false }), scope, editor),
    ).resolves.toBeNull();
    await expect(
      readPruningProtection(
        historyClient({ failure: "site_release_heads" }),
        scope,
        editor,
      ),
    ).resolves.toBeNull();
    await expect(
      readPruningProtection(
        historyClient({ failure: "tenant_member_directory" }),
        scope,
        editor,
      ),
    ).rejects.toThrow("Incomplete page history");
  });
});
