import { describe, expect, it } from "vitest";

import {
  assertMatchingImportTargets,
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
        storage: new URL("https://projalpha123.supabase.co"),
        dbUrl:
          "postgresql://postgres:secret@db.projalpha123.supabase.co:5432/postgres",
      }),
    ).not.toThrow();
  });

  it("allows matching hosted pooler database username ref and storage ref", () => {
    expect(() =>
      assertMatchingImportTargets({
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
        storage: new URL("http://127.0.0.1:54321"),
        dbUrl: "postgresql://postgres:postgres@localhost:54322/postgres",
      }),
    ).not.toThrow();
    expect(() =>
      assertMatchingImportTargets({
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
    expect(() => assertMatchingImportTargets(input)).toThrow(
      "Database and Storage targets identify different projects",
    );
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
