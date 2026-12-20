import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

import {
  assertApprovedAdminBaseUrl,
  assertMatchingImportTargets,
  formatParentFailure,
  importCareParents,
  rewriteCareParent,
  sourceKey,
} from "../../../scripts/db/import-care-images.mjs";

const TENANT = "11111111-1111-4111-8111-111111111111";
const AUTHOR = "22222222-2222-4222-8222-222222222222";
const FILE_ID = "33333333-3333-4333-8333-333333333333";
const STORAGE = new URL("https://projalpha123.supabase.co");

describe("import-care-images target identity guard (T2)", () => {
  it("allows matching hosted direct database and storage project refs", () => {
    expect(() =>
      assertMatchingImportTargets({
        environment: undefined,
        expectedProjectRef: undefined,
        storage: new URL("https://projalpha123.supabase.co"),
        dbUrl:
          "postgresql://postgres:secret@db.projalpha123.supabase.co:5432/postgres",
      }),
    ).not.toThrow();
  });

  it("allows matching hosted pooler database username ref and storage ref", () => {
    expect(() =>
      assertMatchingImportTargets({
        environment: undefined,
        storage: new URL("https://projalpha123.supabase.co"),
        dbUrl:
          "postgresql://postgres.projalpha123:secret@aws-0-us-east-1.pooler.supabase.com:6543/postgres",
        expectedProjectRef: "projalpha123",
      }),
    ).not.toThrow();
  });

  it("allows loopback-to-loopback local development targets", () => {
    expect(() =>
      assertMatchingImportTargets({
        environment: undefined,
        expectedProjectRef: undefined,
        storage: new URL("http://127.0.0.1:54321"),
        dbUrl: "postgresql://postgres:postgres@localhost:54322/postgres",
      }),
    ).not.toThrow();
    expect(() =>
      assertMatchingImportTargets({
        environment: undefined,
        expectedProjectRef: undefined,
        storage: new URL("http://[::1]:54321"),
        dbUrl: "postgresql://postgres:postgres@[::1]:54322/postgres",
      }),
    ).not.toThrow();
  });

  it.each([
    [
      "mismatched hosted direct DB ref",
      {
        storage: new URL("https://projalpha123.supabase.co"),
        dbUrl:
          "postgresql://postgres:secret@db.projbeta456.supabase.co:5432/postgres",
      },
    ],
    [
      "mismatched hosted pooler DB ref",
      {
        storage: new URL("https://projalpha123.supabase.co"),
        dbUrl:
          "postgresql://postgres.projbeta456:secret@aws-0-us-east-1.pooler.supabase.com:6543/postgres",
      },
    ],
    [
      "hosted storage paired with loopback DB",
      {
        storage: new URL("https://projalpha123.supabase.co"),
        dbUrl: "postgresql://postgres:postgres@127.0.0.1:54322/postgres",
      },
    ],
    [
      "loopback storage paired with hosted DB",
      {
        storage: new URL("http://127.0.0.1:54321"),
        dbUrl:
          "postgresql://postgres:secret@db.projalpha123.supabase.co:5432/postgres",
      },
    ],
    [
      "hosted pooler DB without project ref suffix",
      {
        storage: new URL("https://projalpha123.supabase.co"),
        dbUrl:
          "postgresql://postgres:secret@aws-0-us-east-1.pooler.supabase.com:6543/postgres",
      },
    ],
    [
      "explicit expectedProjectRef mismatching hosted targets",
      {
        storage: new URL("https://projalpha123.supabase.co"),
        dbUrl:
          "postgresql://postgres:secret@db.projalpha123.supabase.co:5432/postgres",
        expectedProjectRef: "projgamma789",
      },
    ],
    [
      "explicit expectedProjectRef set against loopback targets",
      {
        storage: new URL("http://127.0.0.1:54321"),
        dbUrl: "postgresql://postgres:postgres@127.0.0.1:54322/postgres",
        expectedProjectRef: "projalpha123",
      },
    ],
  ])("rejects %s before any DB or upload call", (_label, input) => {
    expect(() =>
      assertMatchingImportTargets({
        environment: undefined,
        expectedProjectRef: undefined,
        ...input,
      }),
    ).toThrow("Database and Storage targets identify different projects");
  });
});

describe("import-care-images legacy GIF diagnostic (T1)", () => {
  it.each(["png", "jpg", "webp"])("accepts verified .%s key", (ext) => {
    const key = `editor/${TENANT}/${AUTHOR}/${FILE_ID}.${ext}`;
    const address = `${STORAGE.origin}/storage/v1/object/public/document-uploads/${key}`;
    expect(sourceKey(address, STORAGE, TENANT, AUTHOR)).toBe(key);
  });

  it("refuses a verified legacy .gif with an owner-disposition diagnostic", () => {
    const address = `${STORAGE.origin}/storage/v1/object/public/document-uploads/editor/${TENANT}/${AUTHOR}/${FILE_ID}.gif`;
    expect(() => sourceKey(address, STORAGE, TENANT, AUTHOR)).toThrow(
      "Unsupported legacy GIF requires owner disposition",
    );
  });

  it("still throws unverified errors for wrong author or wrong origin .gif addresses", () => {
    const wrongAuthor = `${STORAGE.origin}/storage/v1/object/public/document-uploads/editor/${TENANT}/44444444-4444-4444-8444-444444444444/${FILE_ID}.gif`;
    expect(() => sourceKey(wrongAuthor, STORAGE, TENANT, AUTHOR)).toThrow(
      "Unverified source key",
    );
    const wrongOrigin = `https://other.supabase.co/storage/v1/object/public/document-uploads/editor/${TENANT}/${AUTHOR}/${FILE_ID}.gif`;
    expect(() => sourceKey(wrongOrigin, STORAGE, TENANT, AUTHOR)).toThrow(
      "Unverified source address",
    );
  });
});

describe("import-care-images DB routing override and unverified hosted target guards (T10)", () => {
  it.each([
    [
      "query host override on hosted DB URL",
      {
        storage: new URL("https://projalpha123.supabase.co"),
        dbUrl:
          "postgresql://postgres:secret@db.projalpha123.supabase.co:5432/postgres?host=evil.example",
      },
    ],
    [
      "query hostaddr override on loopback DB URL",
      {
        storage: new URL("http://127.0.0.1:54321"),
        dbUrl:
          "postgresql://postgres:postgres@127.0.0.1:54322/postgres?hostaddr=198.51.100.7",
      },
    ],
    [
      "query user override on hosted DB URL",
      {
        storage: new URL("https://projalpha123.supabase.co"),
        dbUrl:
          "postgresql://postgres:secret@db.projalpha123.supabase.co:5432/postgres?user=other",
      },
    ],
    [
      "query service override on hosted DB URL",
      {
        storage: new URL("https://projalpha123.supabase.co"),
        dbUrl:
          "postgresql://postgres:secret@db.projalpha123.supabase.co:5432/postgres?service=prod",
      },
    ],
    [
      "percent-encoded whitespace routing override",
      {
        storage: new URL("https://projalpha123.supabase.co"),
        dbUrl:
          "postgresql://postgres:secret@db.projalpha123.supabase.co:5432/postgres?%20host=evil.example",
      },
    ],
    [
      "ambient PGHOSTADDR override",
      {
        storage: new URL("https://projalpha123.supabase.co"),
        dbUrl:
          "postgresql://postgres:secret@db.projalpha123.supabase.co:5432/postgres",
        environment: { PGHOSTADDR: "198.51.100.7" },
      },
    ],
    [
      "ambient PGSERVICE override",
      {
        storage: new URL("https://projalpha123.supabase.co"),
        dbUrl:
          "postgresql://postgres:secret@db.projalpha123.supabase.co:5432/postgres",
        environment: { PGSERVICE: "prod" },
      },
    ],
    [
      "unverified unrelated hosted targets",
      {
        storage: new URL("https://storage-a.example.com"),
        dbUrl:
          "postgresql://postgres:secret@db-b.other.example.net:5432/postgres",
      },
    ],
    [
      "unverified non-Supabase same-host hosted targets",
      {
        storage: new URL("https://custom.example.com"),
        dbUrl: "postgresql://postgres:secret@custom.example.com:5432/postgres",
      },
    ],
    [
      "non-AWS pooler hostname spoof",
      {
        storage: new URL("https://projalpha123.supabase.co"),
        dbUrl:
          "postgresql://postgres.projalpha123:secret@spoof.pooler.supabase.com:6543/postgres",
      },
    ],
  ])("rejects %s before connecting", (_label, input) => {
    expect(() =>
      assertMatchingImportTargets({
        environment: undefined,
        expectedProjectRef: undefined,
        ...input,
      }),
    ).toThrow(
      /Database URL|database URL|Invalid service origin|Database and Storage targets|Unverified hosted import targets/,
    );
  });
});

describe("import-care-images approved admin origin guard (T11)", () => {
  it("allows approved Core admin origins, explicit allowlisted origins, and loopback paired with loopback storage", () => {
    expect(() =>
      assertApprovedAdminBaseUrl("https://admin.asymmetric.al", {
        storage: new URL("https://projalpha123.supabase.co"),
      }),
    ).not.toThrow();
    expect(() =>
      assertApprovedAdminBaseUrl("https://admin.asymmetric.al/admin", {
        storage: new URL("https://projalpha123.supabase.co"),
      }),
    ).not.toThrow();
    expect(() =>
      assertApprovedAdminBaseUrl("https://preview.asymmetrical.org/admin/", {
        storage: new URL("https://projalpha123.supabase.co"),
      }),
    ).not.toThrow();
    expect(() =>
      assertApprovedAdminBaseUrl("https://preview-123.vercel.app/admin", {
        storage: new URL("https://projalpha123.supabase.co"),
        approvedOrigins: "https://preview-123.vercel.app",
      }),
    ).not.toThrow();
    expect(() =>
      assertApprovedAdminBaseUrl("http://localhost:3030/admin", {
        storage: new URL("http://127.0.0.1:54321"),
      }),
    ).not.toThrow();
  });

  it.each([
    [
      "unapproved third-party https origin",
      "https://attacker.example",
      { storage: new URL("https://projalpha123.supabase.co") },
    ],
    [
      "Core domain suffix spoof",
      "https://admin.asymmetric.al.attacker.example",
      { storage: new URL("https://projalpha123.supabase.co") },
    ],
    [
      "hyphenated Core suffix spoof",
      "https://evil-asymmetric.al",
      { storage: new URL("https://projalpha123.supabase.co") },
    ],
    [
      "plaintext http hosted origin",
      "http://admin.asymmetric.al",
      { storage: new URL("https://projalpha123.supabase.co") },
    ],
    [
      "embedded credentials in admin URL",
      "https://user:pass@admin.asymmetric.al",
      { storage: new URL("https://projalpha123.supabase.co") },
    ],
    [
      "unexpected admin path",
      "https://admin.asymmetric.al/other-app",
      { storage: new URL("https://projalpha123.supabase.co") },
    ],
    [
      "all-slash admin path",
      "https://admin.asymmetric.al//",
      { storage: new URL("https://projalpha123.supabase.co") },
    ],
    [
      "double-slash suffix after /admin",
      "https://admin.asymmetric.al/admin//",
      { storage: new URL("https://projalpha123.supabase.co") },
    ],
    [
      "query string on admin base URL",
      "https://admin.asymmetric.al/admin?next=https://evil.example",
      { storage: new URL("https://projalpha123.supabase.co") },
    ],
    [
      "loopback admin paired with hosted storage",
      "http://localhost:3030",
      { storage: new URL("https://projalpha123.supabase.co") },
    ],
    [
      "hosted admin paired with loopback storage",
      "https://admin.asymmetric.al",
      { storage: new URL("http://127.0.0.1:54321") },
    ],
  ])(
    "rejects %s before any download or upload",
    (_label, adminUrl, options) => {
      expect(() => assertApprovedAdminBaseUrl(adminUrl, options)).toThrow(
        "Unapproved admin base URL",
      );
    },
  );
});

describe("import-care-images parent pre-validation (T12)", () => {
  it("validates every source key and storage owner before uploading the first image so a trailing .gif leaves zero partial uploads", async () => {
    const secondId = "44444444-4444-4444-8444-444444444444";
    const validSrc = `${STORAGE.origin}/storage/v1/object/public/document-uploads/editor/${TENANT}/${AUTHOR}/${FILE_ID}.png`;
    const gifSrc = `${STORAGE.origin}/storage/v1/object/public/document-uploads/editor/${TENANT}/${AUTHOR}/${secondId}.gif`;

    const body = JSON.stringify({
      type: "doc",
      content: [
        { type: "image", attrs: { src: validSrc } },
        { type: "image", attrs: { src: gifSrc } },
      ],
    });

    const db = {
      query: vi.fn(async (sql: string) => {
        if (sql.includes("from public.member_care_private_notes")) {
          return { rows: [{ body }], rowCount: 1 };
        }

        return {
          rows: [{ id: "obj-1", metadata: {}, version: "v1" }],
          rowCount: 1,
        };
      }),
    };

    const store = vi.fn(async () => "55555555-5555-4555-8555-555555555555");

    await expect(
      rewriteCareParent(db, {
        purpose: "care-note",
        id: "66666666-6666-4666-8666-666666666666",
        tenant: TENANT,
        author: AUTHOR,
        storage: STORAGE,
        store,
      }),
    ).rejects.toThrow("Unsupported legacy GIF requires owner disposition");
    expect(store).not.toHaveBeenCalled();
  });

  it("checks storage ownership of all unique keys before uploading the first image", async () => {
    const secondId = "44444444-4444-4444-8444-444444444444";
    const firstKey = `editor/${TENANT}/${AUTHOR}/${FILE_ID}.png`;
    const secondKey = `editor/${TENANT}/${AUTHOR}/${secondId}.webp`;
    const body = `<p>Two</p><img src="${STORAGE.origin}/storage/v1/object/public/document-uploads/${firstKey}"/><img src="${STORAGE.origin}/storage/v1/object/public/document-uploads/${secondKey}"/>`;

    const db = {
      query: vi.fn(async (sql: string, params?: unknown[]) => {
        if (sql.includes("from public.member_care_activities")) {
          return { rows: [{ body }], rowCount: 1 };
        }

        if (sql.includes("from storage.objects") && params?.[0] === firstKey) {
          return {
            rows: [{ id: "obj-1", metadata: {}, version: "v1" }],
            rowCount: 1,
          };
        }

        return { rows: [], rowCount: 0 };
      }),
    };

    const store = vi.fn(async () => "55555555-5555-4555-8555-555555555555");

    await expect(
      rewriteCareParent(db, {
        purpose: "care-thread",
        id: "66666666-6666-4666-8666-666666666666",
        tenant: TENANT,
        author: AUTHOR,
        storage: STORAGE,
        store,
      }),
    ).rejects.toThrow("Storage ownership unverified");
    expect(store).not.toHaveBeenCalled();
  });
});

describe("import-care-images sanitized per-parent failure reporting (T13)", () => {
  it("reports sanitized parentId, purpose, and closed reason code without leaking secrets or raw URLs", async () => {
    const parentId = "77777777-7777-4777-8777-777777777777";
    const gifSrc = `${STORAGE.origin}/storage/v1/object/public/document-uploads/editor/${TENANT}/${AUTHOR}/${FILE_ID}.gif`;

    const secretError = new Error(
      `Bearer super-secret-jwt-token failed at ${gifSrc} postgresql://postgres:topsecret@db.projalpha123.supabase.co/postgres`,
    );

    const sanitizedUnknown = formatParentFailure({
      parentId,
      purpose: "care-note",
      error: secretError,
    });

    expect(sanitizedUnknown).toEqual({
      parentId,
      purpose: "care-note",
      reason: "import_failed",
    });
    const serialized = JSON.stringify(sanitizedUnknown);
    expect(serialized).not.toContain("super-secret-jwt-token");
    expect(serialized).not.toContain("topsecret");
    expect(serialized).not.toContain("https://");
    expect(serialized).not.toContain("postgresql://");

    const failures: {
      parentId: string;
      purpose: string;
      reason: string;
    }[] = [];

    const db = {
      query: vi.fn(async (sql: string) => {
        if (sql === "BEGIN" || sql === "COMMIT" || sql === "ROLLBACK") {
          return { rows: [], rowCount: 0 };
        }

        if (sql.includes("select id from public.member_care_activities")) {
          return { rows: [{ id: parentId }], rowCount: 1 };
        }

        if (sql.includes("select description as body")) {
          return {
            rows: [{ body: `<p>Note</p><img src="${gifSrc}"/>` }],
            rowCount: 1,
          };
        }

        if (sql.includes("select count(*)")) {
          return { rows: [{ count: "1" }], rowCount: 1 };
        }

        return { rows: [], rowCount: 0 };
      }),
    };

    const result = await importCareParents(db, {
      tenant: TENANT,
      author: AUTHOR,
      storage: STORAGE,
      store: vi.fn(),
      onFailure: (failure: {
        parentId: string;
        purpose: string;
        reason: string;
      }) => failures.push(failure),
    });

    expect(result.unresolved).toBe(1);
    expect(failures).toEqual([
      {
        parentId,
        purpose: "care-thread",
        reason: "unsupported_legacy_gif",
      },
    ]);
  });
});

describe("import-care-images case-insensitive legacy storage URL detection (N5)", () => {
  it("matches mixed-case /public/document-uploads/ URLs in sourceKey, rewriteCareParent, and importCareParents", async () => {
    const key = `editor/${TENANT}/${AUTHOR}/${FILE_ID}.png`;
    const mixedCaseUrl = `${STORAGE.origin}/storage/v1/object/PUBLIC/Document-Uploads/${key}`;
    expect(sourceKey(mixedCaseUrl, STORAGE, TENANT, AUTHOR)).toBe(key);

    const parentId = "88888888-8888-4888-8888-888888888888";
    const assetId = "99999999-9999-4999-8999-999999999999";
    let body = `<p>Legacy</p><IMG SRC="${mixedCaseUrl}"/>`;
    const queries: string[] = [];

    const db = {
      query: vi.fn(async (sql: string, params?: unknown[]) => {
        queries.push(sql);

        if (sql === "BEGIN" || sql === "COMMIT" || sql === "ROLLBACK") {
          return { rows: [], rowCount: 0 };
        }

        if (sql.includes("select id from public.member_care_activities")) {
          return { rows: [{ id: parentId }], rowCount: 1 };
        }

        if (sql.includes("select id from public.member_care_private_notes")) {
          return { rows: [], rowCount: 0 };
        }

        if (sql.includes("select description as body")) {
          return { rows: [{ body }], rowCount: 1 };
        }

        if (
          sql.includes("from storage.objects") &&
          (params?.[0] === key || params?.[1] === key)
        ) {
          return {
            rows: [{ id: "obj-mixed", metadata: {}, version: "v1" }],
            rowCount: 1,
          };
        }

        if (sql.includes("from public.media_assets")) {
          return { rows: [{ id: assetId }], rowCount: 1 };
        }

        if (sql.startsWith("update public.member_care_activities")) {
          body = z.string().parse(params?.[0]);

          return { rows: [], rowCount: 1 };
        }

        if (sql.includes("from public.media_uses")) {
          return { rows: [{ id: "use-1" }], rowCount: 1 };
        }

        if (sql.includes("select count(*)")) {
          return { rows: [{ count: "0" }], rowCount: 1 };
        }

        return { rows: [], rowCount: 0 };
      }),
    };

    const store = vi.fn(async () => assetId);

    const result = await importCareParents(db, {
      onFailure: undefined,
      tenant: TENANT,
      author: AUTHOR,
      storage: STORAGE,
      store,
    });

    expect(result).toEqual({
      changed: 1,
      unresolved: 0,
      remaining: { "care-thread": 0, "care-note": 0 },
    });
    expect(store).toHaveBeenCalledOnce();
    expect(body).toContain(`/api/media/${assetId}`);
    expect(body).not.toContain("Document-Uploads");

    const activities = queries.filter((sql) =>
      sql.includes("select id from public.member_care_activities"),
    );

    expect(activities.length).toBeGreaterThan(0);

    for (const sql of activities) {
      expect(sql).toContain("lower(description)");
    }

    const notes = queries.filter((sql) =>
      sql.includes("select id from public.member_care_private_notes"),
    );

    expect(notes.length).toBeGreaterThan(0);

    for (const sql of notes) {
      expect(sql).toContain("lower(content)");
    }

    const counts = queries.filter((sql) => sql.includes("select count(*)"));
    expect(counts.length).toBeGreaterThan(0);

    for (const sql of counts) {
      expect(sql).toMatch(/lower\((?:description|content)\)/);
    }

    expect(queries.some((q) => q.includes("lower(description)"))).toBe(true);
  });

  it("includes JSON-escaped slash legacy URLs in importCareParents selection and rewrites them", async () => {
    const key = `editor/${TENANT}/${AUTHOR}/${FILE_ID}.png`;
    const url = `${STORAGE.origin}/storage/v1/object/public/document-uploads/${key}`;
    const escapedUrl = url.replaceAll("/", "\\/");
    const parentId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const assetId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    let body = `{"type":"doc","content":[{"type":"image","attrs":{"src":"${escapedUrl}"}}]}`;
    const queries: string[] = [];

    const db = {
      query: vi.fn(async (sql: string, params?: unknown[]) => {
        queries.push(sql);

        if (sql === "BEGIN" || sql === "COMMIT" || sql === "ROLLBACK") {
          return { rows: [], rowCount: 0 };
        }

        if (sql.includes("select id from public.member_care_activities")) {
          return { rows: [{ id: parentId }], rowCount: 1 };
        }

        if (sql.includes("select id from public.member_care_private_notes")) {
          return { rows: [], rowCount: 0 };
        }

        if (sql.includes("select description as body")) {
          return { rows: [{ body }], rowCount: 1 };
        }

        if (
          sql.includes("from storage.objects") &&
          (params?.[0] === key || params?.[1] === key)
        ) {
          return {
            rows: [{ id: "obj-escaped", metadata: {}, version: "v1" }],
            rowCount: 1,
          };
        }

        if (sql.includes("from public.media_assets")) {
          return { rows: [{ id: assetId }], rowCount: 1 };
        }

        if (sql.startsWith("update public.member_care_activities")) {
          body = z.string().parse(params?.[0]);

          return { rows: [], rowCount: 1 };
        }

        if (sql.includes("from public.media_uses")) {
          return { rows: [{ id: "use-escaped" }], rowCount: 1 };
        }

        if (sql.includes("select count(*)")) {
          return { rows: [{ count: "0" }], rowCount: 1 };
        }

        return { rows: [], rowCount: 0 };
      }),
    };

    const store = vi.fn(async () => assetId);

    const result = await importCareParents(db, {
      onFailure: undefined,
      tenant: TENANT,
      author: AUTHOR,
      storage: STORAGE,
      store,
    });

    expect(result).toEqual({
      changed: 1,
      unresolved: 0,
      remaining: { "care-thread": 0, "care-note": 0 },
    });
    expect(body).toContain(`/api/media/${assetId}`);
    expect(body).not.toContain("document-uploads");

    const activities = queries.filter((sql) =>
      sql.includes("select id from public.member_care_activities"),
    );

    expect(activities.length).toBeGreaterThan(0);

    for (const sql of activities) {
      expect(sql).toContain("pg_catalog.replace(description");
    }

    const notes = queries.filter((sql) =>
      sql.includes("select id from public.member_care_private_notes"),
    );

    expect(notes.length).toBeGreaterThan(0);

    for (const sql of notes) {
      expect(sql).toContain("pg_catalog.replace(content");
    }

    expect(queries.some((q) => q.includes("is json object"))).toBe(true);
  });
});
