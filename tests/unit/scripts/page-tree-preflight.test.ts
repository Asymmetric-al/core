import { spawnSync } from "node:child_process";
import { expect, test } from "vitest";
import { reconcilePageTree } from "../../../scripts/cms/check-page-tree.mjs";

test("stops before connecting if no release target was supplied", () => {
  const result = spawnSync(
    process.execPath,
    ["scripts/cms/check-page-tree.mjs"],
    {
      env: { PATH: process.env.PATH },
      encoding: "utf-8",
    },
  );

  expect(result.status).toBe(2);
  expect(result.stderr).toContain("Could not verify the page inventory");
  expect(result.stdout).toBe("");
});

const tenant = "00000000-0000-4000-8000-000000000001";
const site = "00000000-0000-4000-8000-000000000002";
const other = "00000000-0000-4000-8000-000000000003";
const page = "00000000-0000-4000-8000-000000000004";
const rival = "00000000-0000-4000-8000-000000000005";

const draft = {
  tenant,
  site,
  locale: "en",
  kind: "draft",
  path: "/visit",
  page,
  source: page,
  issue: null,
  known: true,
  live: false,
};

const inventory = {
  sites: [
    { tenant, site },
    { tenant, site: other },
  ],
  treeInstalled: false,
  pages: 1,
  total: 1,
  claims: [draft],
};

test("reconciles scoped ownership and explicit retirements without an inferred cross-site owner", () => {
  const claims = [
    draft,
    { ...draft, site: other, page: rival, source: rival },
    { ...draft, kind: "literal", page: null, source: "link" },
  ];

  const report = reconcilePageTree(
    { ...inventory, pages: 2, total: claims.length, claims },
    [
      {
        tenant,
        site,
        locale: "en",
        source: "static",
        path: "/archive",
        page: null,
        retired: true,
      },
    ],
  );

  expect(report.exitCode).toBe(0);
  expect(report.totals.retired).toBe(1);
  expect(report.totals.quarantined).toBe(0);
  expect(report.claims).toContainEqual(
    expect.objectContaining({ source: "link", page, disposition: "mapped" }),
  );
  expect(report.claims).toContainEqual(
    expect.objectContaining({
      kind: "reserved",
      site,
      path: "/api",
      disposition: "mapped",
    }),
  );
});

test("keeps the live owner's exact claim, even when a different draft held the address first", () => {
  const claims = [
    { ...draft, page: rival, source: rival },
    draft,
    { ...draft, kind: "release", live: true, source: "live" },
  ];

  const report = reconcilePageTree({
    ...inventory,
    pages: 2,
    total: claims.length,
    claims,
  });

  expect(report.claims).toContainEqual(
    expect.objectContaining({ source: rival, disposition: "quarantined" }),
  );
  expect(report.claims).toContainEqual(
    expect.objectContaining({ source: page, disposition: "mapped" }),
  );
});

test.each(["/Visit Us", "/taken", null])(
  "matches a menu by live page ID even when the draft at %s cannot be mapped",
  (path) => {
    const menu = { ...draft, kind: "menu", source: "menu", path: null };
    const owner = { ...draft, source: rival, page: rival, path: "/taken" };

    const claims = [
      menu,
      { ...draft, path },
      owner,
      { ...owner, kind: "release", live: true, source: "taken" },
    ];

    const input = { ...inventory, pages: 2, total: claims.length + 1 };
    const release = { ...draft, kind: "release", source: "release" };

    const live = reconcilePageTree({
      ...input,
      claims: [...claims, { ...release, live: true }],
    });

    expect(live.claims).toContainEqual(
      expect.objectContaining({ kind: "menu", page, disposition: "mapped" }),
    );

    const past = reconcilePageTree({
      ...input,
      claims: [...claims, release],
    });

    expect(past.unassigned).toContainEqual(
      expect.objectContaining({ kind: "menu", page }),
    );
  },
);

test("does not map a menu with a conflicting released address, a foreign target or a reserved page", () => {
  const claims = [
    draft,
    { ...draft, kind: "menu", source: "link", path: "/somewhere-else" },
    { ...draft, kind: "menu", source: "foreign", site: other, path: null },
    { ...draft, source: rival, page: rival, path: "/login" },
    { ...draft, kind: "menu", page: rival, source: "reserved", path: null },
  ];

  const report = reconcilePageTree({
    ...inventory,
    pages: 2,
    total: claims.length,
    claims,
  });

  expect(report.exitCode).toBe(0);
  expect(report.blocking).toHaveLength(0);
  expect(report.unassigned).toHaveLength(4);
  expect(report.unassigned).toContainEqual(
    expect.objectContaining({
      source: "reserved",
      reason: "not matched to one page on this list",
    }),
  );
});

test.each([
  { path: "/Visit Us", reason: "invalid address" },
  { path: "/about/team", reason: "invalid address" },
  { path: "//visit", reason: "invalid address" },
  { path: "/login", reason: "reserved or source-owned route" },
  { path: null, reason: "missing draft address" },
])(
  "lists an unusable flat draft at $path without relaxing the live address rules",
  ({ path, reason }) => {
    const report = reconcilePageTree({
      ...inventory,
      claims: [{ ...draft, path }],
    });

    expect(report.exitCode).toBe(0);
    expect(report.unassigned).toEqual([
      expect.objectContaining({
        page,
        reason,
        path: path === "//visit" ? null : path,
      }),
    ]);

    const live = { ...draft, path, kind: "release", live: true };

    expect(
      reconcilePageTree({
        ...inventory,
        total: 2,
        claims: [draft, live],
      }).exitCode,
    ).toBe(path === "/about/team" ? 0 : 1);
  },
);

test("only draft problems of a closed organization are advisory", () => {
  const release = { ...draft, kind: "release", source: "release" };

  const claims = [
    { ...draft, currentPath: "/elsewhere" },
    release,
    { ...draft, page: rival, source: rival, path: "/other" },
    { ...release, path: "/other", live: true },
  ];

  const input = { ...inventory, claims, total: claims.length, pages: 2 };
  const closed = reconcilePageTree({ ...input, closedTenants: [tenant] });

  expect(closed.exitCode).toBe(0);
  expect(closed.unassigned).toEqual([
    expect.objectContaining({ page, reason: "page has left this address" }),
    expect.objectContaining({ page: rival, reason: "another page is live" }),
  ]);
  expect(reconcilePageTree(input).blocking).toHaveLength(2);

  const badLive = { ...release, live: true, path: "/login" };

  expect(
    reconcilePageTree({
      ...inventory,
      closedTenants: [tenant],
      claims: [draft, badLive],
      total: 2,
    }).blocking,
  ).toEqual([expect.objectContaining({ kind: "release" })]);
});

test("does not assign a legacy claim with no declared owner to a draft with the same spelling", () => {
  const report = reconcilePageTree(inventory, [
    {
      tenant,
      site,
      locale: "en",
      source: "unresolved",
      path: "/visit",
      page: null,
      retired: false,
    },
  ]);

  expect(report.exitCode).toBe(1);
  expect(report.claims).toContainEqual(
    expect.objectContaining({
      source: "unresolved",
      disposition: "quarantined",
    }),
  );
});

test("stops on the wrong schema, a missing page or incomplete claim count", () => {
  expect(() =>
    reconcilePageTree({ ...inventory, treeInstalled: true }),
  ).toThrow("The page tree upgrade has already started.");
  expect(() => reconcilePageTree({ ...inventory, total: 2 })).toThrow(
    "Expected the complete flat page inventory.",
  );
  expect(() => reconcilePageTree({ ...inventory, pages: 2 })).toThrow(
    "The inventory does not reconcile.",
  );
});

test("accounts for non-page links and matches only the address of an internal page", () => {
  const paths = [
    "https://example.org/",
    "http://example.org/",
    "mailto:team@example.org",
    "tel:+123456",
    "#team",
    "/visit#team",
    "/visit?section=1#team",
    "/checkout?fund_id=x",
    "/help/about#team",
  ];

  const claims = [
    draft,
    ...paths.map((path, index) => ({
      ...draft,
      kind: index === 0 ? "menu" : "literal",
      path,
      source: String(index),
      page: null,
    })),
  ];

  const report = reconcilePageTree({
    ...inventory,
    claims,
    total: claims.length,
  });

  expect(report.exitCode).toBe(0);
  expect(report.totals).toMatchObject({
    external: 2,
    mail: 1,
    phone: 1,
    fragment: 1,
    unassigned: 2,
  });
  expect(report.claims).toContainEqual(
    expect.objectContaining({ source: "5", page, disposition: "mapped" }),
  );
  expect(report.claims).toContainEqual(
    expect.objectContaining({ source: "6", page, disposition: "mapped" }),
  );
  expect(JSON.stringify(report)).not.toContain("team@example.org");
});

test("lists unresolved links without stopping for their destination, source or scope", () => {
  const link = { ...draft, kind: "literal", page: null };

  const paths = [
    "/gone",
    "visit",
    "https://",
    "/visit/",
    "/vis%69t",
    "/files/report.pdf",
    "/api/media/1",
    "/login",
    "/donor-dashboard/history",
    "/auth/example",
    "/give",
  ];

  const links = [
    ...paths.map((path) => ({ ...link, path })),
    { ...link, known: false },
    { ...link, locale: "de" },
    { ...link, kind: "menu", issue: "multiple menu targets", page },
    { ...link, kind: "menu", path: "/missing", live: true },
    { ...link, path: "/missing", live: true },
  ];

  const claims = [draft, ...links];

  const report = reconcilePageTree({
    ...inventory,
    total: claims.length,
    claims,
  });

  expect(report.exitCode).toBe(0);
  expect(report.blocking).toHaveLength(0);
  expect(report.unassigned).toHaveLength(links.length);

  for (const row of report.unassigned) {
    expect(row).toMatchObject({
      reason: "not matched to one page on this list",
    });
  }
});

test.each([false, true])(
  "does not assign links to a missing page (live %s)",
  (live) => {
    const release = {
      ...draft,
      kind: "release",
      path: "/old",
      source: "release",
      live,
    };

    const claims = [release, { ...draft, site: other }];

    const inspect = () =>
      reconcilePageTree({ ...inventory, claims, total: claims.length });

    expect(inspect().exitCode).toBe(live ? 1 : 0);
    expect(inspect().claims).toContainEqual(
      expect.objectContaining({
        source: "release",
        disposition: live ? "quarantined" : "unassigned",
        reason: "page no longer exists",
      }),
    );

    const withLink = [
      ...claims,
      { ...draft, kind: "literal", path: "/old", source: "link", page: null },
    ];

    const report = reconcilePageTree({
      ...inventory,
      claims: withLink,
      total: withLink.length,
    });

    expect(report.exitCode).toBe(live ? 1 : 0);
    expect(report.unassigned).toContainEqual(
      expect.objectContaining({
        source: "link",
        reason: "not matched to one page on this list",
      }),
    );
  },
);

test.each([false, true])(
  "keeps missing pages in address history (another former owner %s)",
  (disputed) => {
    const address = { ...draft, path: "/news" };
    const release = { ...address, kind: "release", source: "existing" };

    const claims = [
      address,
      { ...release, page: rival, source: "deleted" },
      ...(disputed ? [release] : []),
      { ...address, kind: "literal", page: null, source: "link" },
    ];

    const report = reconcilePageTree({
      ...inventory,
      total: claims.length,
      claims,
    });

    expect(report.exitCode).toBe(1);
    expect(report.unassigned).toContainEqual(
      expect.objectContaining({ source: "link" }),
    );
    expect(report.unassigned).toContainEqual(
      expect.objectContaining({
        source: "deleted",
        reason: "page no longer exists",
      }),
    );

    expect(disputed ? report.unassigned : report.blocking).toContainEqual(
      expect.objectContaining(
        disputed
          ? { source: "existing", reason: "disputed history" }
          : { source: page, reason: "reserved by another page's history" },
      ),
    );
  },
);

test("lists a home fragment without a home page and maps it once the home page exists", () => {
  const link = {
    ...draft,
    kind: "literal",
    page: null,
    path: "/#support-our-ministry",
    source: "starter",
  };

  const report = reconcilePageTree({
    ...inventory,
    claims: [draft, link],
    total: 2,
  });

  expect(report.exitCode).toBe(0);
  expect(report.unassigned).toEqual([
    expect.objectContaining({
      source: "starter",
      reason: "not matched to one page on this list",
    }),
  ]);

  const home = { ...draft, path: "/" };

  expect(
    reconcilePageTree({ ...inventory, claims: [home, link], total: 2 }).claims,
  ).toContainEqual(
    expect.objectContaining({ source: "starter", disposition: "mapped", page }),
  );
  expect(
    reconcilePageTree({
      ...inventory,
      claims: [draft, { ...link, path: "/" }],
      total: 2,
    }).exitCode,
  ).toBe(0);
});

test.each(["/operator", "/old address"])(
  "keeps an immutable past address %s unassigned and blocks it when live",
  (path) => {
    const release = { ...draft, path, kind: "release", source: "past" };

    const inspect = (live: boolean) =>
      reconcilePageTree({
        ...inventory,
        claims: [draft, { ...release, live }],
        total: 2,
      });

    expect(inspect(false).exitCode).toBe(0);
    expect(inspect(false).unassigned).toContainEqual(
      expect.objectContaining({ path, source: "past" }),
    );
    expect(inspect(true).exitCode).toBe(1);
  },
);

test.each(["project", "missionary"])(
  "only a live %s release prevents another page from using its address",
  (subjectKind) => {
    const release = {
      ...draft,
      kind: "release",
      page: rival,
      source: "release",
      subjectKind,
    };

    const previous = {
      ...draft,
      page: rival,
      path: "/elsewhere",
      source: rival,
    };

    const inspect = (live: boolean) =>
      reconcilePageTree({
        ...inventory,
        claims: [draft, previous, { ...release, live }],
        total: 3,
        pages: 2,
      });

    const clear = inspect(false);

    expect(clear.exitCode).toBe(0);
    expect(clear.claims).toContainEqual(
      expect.objectContaining({ source: page, disposition: "mapped" }),
    );
    expect(clear.unassigned).toContainEqual(
      expect.objectContaining({ source: "release" }),
    );
    expect(inspect(true).blocking).toContainEqual(
      expect.objectContaining({ source: page, reason: "another page is live" }),
    );
  },
);

test("blocks a draft at a disputed address unless it is the live owner", () => {
  const claims = [
    draft,
    {
      ...draft,
      kind: "release",
      subjectKind: "article",
      source: "first",
      page: other,
    },
    {
      ...draft,
      kind: "release",
      subjectKind: "standard",
      source: "second",
      page: rival,
    },
  ];

  const report = reconcilePageTree({
    ...inventory,
    total: claims.length,
    claims,
  });

  expect(report.exitCode).toBe(1);
  expect(report.blocking).toEqual([
    expect.objectContaining({ source: page, reason: "disputed history" }),
  ]);

  const live = [
    ...claims,
    { ...draft, kind: "release", source: "current", live: true },
  ];

  expect(
    reconcilePageTree({ ...inventory, total: live.length, claims: live })
      .exitCode,
  ).toBe(0);
});

test("only current pages compete for home, even if several pages used to be home", () => {
  const home = { ...draft, path: "/" };
  const former = { ...home, kind: "release", page: rival, source: "former" };

  const claims = [
    home,
    former,
    { ...former, page: other, source: "deleted" },
    { ...draft, page: rival, source: rival, path: "/welcome" },
    { ...home, kind: "literal", source: "link", page: null },
  ];

  const report = reconcilePageTree(
    { ...inventory, pages: 2, total: claims.length, claims },
    [
      {
        tenant,
        site,
        locale: "en",
        path: "/",
        page,
        retired: false,
        source: "legacy",
      },
    ],
  );

  expect(report.exitCode).toBe(0);
  expect(report.claims).toContainEqual(
    expect.objectContaining({ source: "link", disposition: "mapped", page }),
  );
  expect(report.unassigned).toContainEqual(
    expect.objectContaining({ source: "former" }),
  );

  const competing = [home, { ...home, page: rival, source: rival }, former];

  expect(
    reconcilePageTree({
      ...inventory,
      pages: 2,
      total: competing.length,
      claims: competing,
    }).blocking,
  ).toHaveLength(2);
});

test("a withdrawn page may keep its last address but cannot return to one it left", () => {
  const history = [
    { ...draft, kind: "release", source: "old" },
    { ...draft, kind: "release", source: "new", path: "/welcome" },
  ];

  const inspect = (path: string) =>
    reconcilePageTree({
      ...inventory,
      claims: [{ ...draft, path, currentPath: "/welcome" }, ...history],
      total: 3,
    });

  expect(inspect("/visit").blocking).toEqual([
    expect.objectContaining({
      source: page,
      reason: "page has left this address",
    }),
  ]);
  expect(inspect("/welcome").exitCode).toBe(0);
  expect(inspect("/new").exitCode).toBe(0);
});

test("lists past releases in other languages only for known websites and stops for live ones", () => {
  const release = {
    ...draft,
    kind: "release",
    locale: "de",
    source: "translation",
  };

  const inspect = (known: boolean, live: boolean) =>
    reconcilePageTree({
      ...inventory,
      claims: [draft, { ...release, known, live }],
      total: 2,
    });

  const past = inspect(true, false);
  expect(past.exitCode).toBe(0);
  expect(past.unassigned).toEqual([
    expect.objectContaining({
      source: "translation",
      reason: "past release in another language",
    }),
  ]);
  expect(inspect(true, true).exitCode).toBe(1);
  expect(inspect(false, false).exitCode).toBe(1);
});

test("prints only local paths in the inventory and its summary lists", () => {
  const claims = [
    draft,
    { ...draft, kind: "menu", path: "//example.org/visit", page: null },
    { ...draft, kind: "literal", path: "/\\example.org/visit", page: null },
    { ...draft, kind: "literal", path: "/visit?from=menu#team", page: null },
  ];

  const report = reconcilePageTree({
    ...inventory,
    claims,
    total: claims.length,
  });

  expect(report.exitCode).toBe(0);
  expect(JSON.stringify(report)).not.toContain("example.org");
  expect(report.unassigned).toEqual([
    expect.objectContaining({ kind: "menu", path: null }),
    expect.objectContaining({ kind: "literal", path: null }),
  ]);
  expect(report.claims).toContainEqual(
    expect.objectContaining({ kind: "literal", path: "/visit", page }),
  );
});
