import { NextRequest } from "next/server";
import { Client } from "pg";
import sharp from "sharp";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  test,
  vi,
} from "vitest";
import { z } from "zod";

import { IDENTITY, clearanceIds, grantId, seedClearance } from "./harness";
import { photoCalls } from "./photo-harness";
import { ADMIN_URL, IN_MIGRATE_JOB } from "../issue-2678/harness";
import { databaseRequests } from "../issue-2671/foreign-id-requests";
import { fixtureSessionId } from "../shared/provider-session";
import { GET as openMedia } from "../../../../apps/admin/app/api/media/[assetId]/route";
import {
  DELETE as removePhoto,
  POST as setPhoto,
} from "../../../../apps/admin/app/api/admin/workers/[assignmentId]/real-photo/route";
import { POST as reveal } from "../../../../apps/admin/app/api/admin/worker-clearance/workers/[partyId]/reveal/route";
import {
  readColumn,
  readInteger,
  readRow,
  readText,
} from "../../../fixtures/pg-results";

vi.hoisted(() => {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://example.supabase.co");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "worker-photo");
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "service-role");
});

const BUCKET = "cms-media";
const SECRET = "GPSLocationFixture";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies its database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

function memoryStorage() {
  const objects = new Map<string, { bytes: Uint8Array; type: string }>();

  const bodyOf = async (request: Request) => {
    const type = request.headers.get("content-type") ?? "";

    if (!type.startsWith("multipart/form-data")) {
      return { bytes: await request.bytes(), type };
    }

    const file = [...(await request.formData()).values()].find(
      (value) => value instanceof File,
    );

    if (!(file instanceof File)) {
      throw new TypeError("Expected a stored file");
    }

    return { bytes: await file.bytes(), type: file.type };
  };

  const answer = async (request: Request) => {
    const { pathname } = new URL(request.url);
    const path = pathname.slice("/storage/v1/object/".length);
    const signed = `upload/sign/${BUCKET}/`;

    if (path.startsWith(signed)) {
      const key = path.slice(signed.length);

      if (request.method === "POST") {
        return Response.json({ url: `/object/${signed}${key}?token=once` });
      }

      objects.set(key, await bodyOf(request));

      return Response.json({ Key: key });
    }

    if (request.method === "DELETE") {
      const { prefixes } = z
        .object({ prefixes: z.array(z.string()) })
        .parse(await request.json());

      for (const key of prefixes) {
        objects.delete(key);
      }

      return Response.json([]);
    }

    const key = path.replace(/^(?:authenticated\/|info\/)?cms-media\//, "");

    if (request.method === "POST") {
      objects.set(key, await bodyOf(request));

      return Response.json({ Key: key });
    }

    const found = objects.get(key);

    return found
      ? new Response(Buffer.from(found.bytes), {
          headers: { "content-type": found.type },
        })
      : Response.json(
          {
            statusCode: "404",
            error: "not_found",
            message: "Object not found",
          },
          { status: 404 },
        );
  };

  return { objects, answer };
}

describe.skipIf(!ADMIN_URL)(
  "AL-2687 WP14: a worker's real photo through the handlers, on the real database, rolled back",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const callers = databaseRequests(db);
    const service = databaseRequests(db, { role: "service_role" });
    const id = clearanceIds();
    const calls = photoCalls(db, id);
    let storage = memoryStorage();
    let turn: Promise<unknown> = Promise.resolve();

    const people = {
      admin: [id.US, id.mS, "staff"],
      finance: [id.UF, id.mF, "staff"],
      care: [id.UC, id.mC, "staff"],
      donor: [id.UDA, id.mDA, "donor"],
      missionary: [id.UM, id.mM, "missionary"],
      foreign: [id.UBS, id.mBS, "staff"],
      operator: [id.UOP, id.mS, "staff"],
    } as const;

    type Name = keyof typeof people;

    beforeAll(async () => {
      await db.connect();
      await db.query("begin");
      await seedClearance(db, id);
      await db.query("delete from authz.memberships where id = $1", [id.mDAB]);
    });

    beforeEach(async () => {
      storage = memoryStorage();
      vi.stubGlobal(
        "fetch",
        async (input: RequestInfo | URL, init?: RequestInit) => {
          const request = new Request(input, init);

          if (new URL(request.url).pathname.startsWith("/storage/v1/")) {
            return await storage.answer(request);
          }

          const asService =
            request.headers.get("authorization") === "Bearer service-role";

          const next = turn.then(() =>
            (asService ? service : callers).fetch(request),
          );

          turn = Promise.allSettled([next]);

          return await next;
        },
      );
      await db.query("savepoint each_test");
    });

    afterEach(async () => {
      await turn;
      vi.unstubAllGlobals();
      await db.query("rollback to savepoint each_test");

      const unexpected = [
        ...callers.unexpected.splice(0),
        ...service.unexpected.splice(0),
      ];

      if (unexpected.length > 0) {
        throw new Error(unexpected.join("\n"));
      }
    });

    afterAll(async () => {
      await db.query("rollback");
      await db.end();
    });

    const sessionTenantOf = (name: Name) => {
      const home = name === "foreign" ? id.TB : id.TA;

      return people[name][2] === "staff" && name !== "operator"
        ? home
        : undefined;
    };

    async function signIn(name: Name) {
      const [user] = people[name];

      const session = await fixtureSessionId(
        db,
        "authenticated",
        user,
        sessionTenantOf(name),
      );

      callers.actAs({
        user,
        claims: JSON.stringify({
          session_id: session,
          sub: user,
          role: "authenticated",
          aal: name === "operator" ? "aal2" : "aal1",
        }),
      });
    }

    const scoped = (name: Name) => ({
      authorization: "Bearer caller",
      "x-asym-role-class": people[name][2],
      "x-asym-tenant": id.TA,
      "x-asym-assignment": people[name][1],
    });

    async function image(
      name: Name,
      asset: string,
      headers = {},
      { method = "GET", query = "" } = {},
    ) {
      await signIn(name);

      return await openMedia(
        new NextRequest(`http://localhost:3030/api/media/${asset}${query}`, {
          method,
          headers: {
            authorization: "Bearer caller",
            "x-asym-role-class": people[name][2],
            ...headers,
          },
        }),
        { params: Promise.resolve({ assetId: asset }) },
      );
    }

    async function picture() {
      return await sharp({
        create: {
          width: 1000,
          height: 500,
          channels: 3,
          background: { r: 44, g: 112, b: 184 },
        },
      })
        .withExifMerge({
          IFD0: { Make: "WorkerCam", Software: SECRET },
          IFD3: {
            GPSLatitudeRef: "N",
            GPSLatitude: "37/1 46/1 30/1",
          },
        })
        .jpeg()
        .toBuffer();
    }

    const worker = { params: Promise.resolve({ assignmentId: id.wK }) };
    const address = `https://core.example.test/api/admin/workers/${id.wK}/real-photo`;

    async function upload(name: Name = "admin") {
      await signIn(name);
      const form = new FormData();
      form.set("reason", "New passport photo");
      form.set(
        "file",
        new File([new Uint8Array(await picture())], "passport.jpg", {
          type: "image/jpeg",
        }),
      );

      return await setPhoto(
        new NextRequest(address, {
          method: "POST",
          headers: scoped(name),
          body: form,
        }),
        worker,
      );
    }

    async function photoId() {
      await signIn("admin");

      const response = await reveal(
        new NextRequest(
          "https://core.example.test/api/admin/x?includePhoto=1",
          {
            method: "POST",
            headers: { ...scoped("admin"), "content-type": "application/json" },
            body: JSON.stringify({ reason: "Visa paperwork" }),
          },
        ),
        { params: Promise.resolve({ partyId: id.pK }) },
      );

      const answer = readRow(await response.json());
      expect(answer).toMatchObject(IDENTITY);

      return answer.real_photo_asset_id;
    }

    async function uploaded() {
      const response = await upload();
      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toEqual({
        hasRealPhoto: true,
        changed: true,
      });

      return readText(await photoId());
    }

    const reads = async () =>
      readInteger(
        readColumn(
          (
            await db.query(
              "select count(*)::int as n from private.sensitive_read_audit where origin = 'media_real_photo'",
            )
          ).rows[0],
          "n",
        ),
      );

    const refused = async (name: Name, asset: string) => {
      const before = await reads();

      for (const headers of [
        {},
        { "if-none-match": "*" },
        { "x-asym-tenant": id.TA, "x-asym-assignment": people[name][1] },
      ]) {
        const response = await image(name, asset, headers);
        expect(response.status, name).toBe(404);
        await expect(response.arrayBuffer()).resolves.toHaveProperty(
          "byteLength",
          0,
        );
      }

      await expect(reads()).resolves.toBe(before);
    };

    it("stores a picture without its details and opens it to clearance, one recorded read each time", async () => {
      const asset = await uploaded();

      for (const [key, stored] of storage.objects) {
        expect(key.startsWith(`${id.TA}/`), key).toBe(true);

        const { exif, xmp, iptc } = await sharp(
          Buffer.from(stored.bytes),
        ).metadata();

        expect([exif, xmp, iptc], key).toEqual([
          undefined,
          undefined,
          undefined,
        ]);
      }

      for (const count of [1, 2]) {
        const response = await image("admin", asset, { "if-none-match": "*" });
        expect(response.status).toBe(200);
        expect(response.headers.get("cache-control")).toBe("private, no-store");
        expect(response.headers.get("x-content-type-options")).toBe("nosniff");
        expect(response.headers.has("etag")).toBe(false);
        const bytes = Buffer.from(await response.arrayBuffer());
        expect(bytes.toString("latin1")).not.toContain(SECRET);
        const shown = await sharp(bytes).metadata();
        expect(shown.width).toBe(960);
        expect(shown.exif).toBeUndefined();
        expect(response.headers.get("content-length")).toBe(
          String(bytes.byteLength),
        );
        await expect(reads()).resolves.toBe(count);
      }

      await expect(calls.photoReads()).resolves.toContainEqual(
        expect.objectContaining({
          membership_id: id.mS,
          record_ref: id.pK,
          access_basis: "clearance",
          grant_id: null,
        }),
      );
    });

    it("answers 404 and records nothing for everybody else, whatever they send", async () => {
      const asset = await uploaded();

      for (const name of [
        "finance",
        "care",
        "donor",
        "missionary",
        "foreign",
        "operator",
      ] as const) {
        await expect(refused(name, asset)).resolves.toBeUndefined();
      }
    });

    it("records nothing for HEAD or for a size the picture does not have, and answers them as it answers a stranger", async () => {
      const asset = await uploaded();
      const missing = { query: "?variant=w1600" };

      for (const name of ["admin", "finance"] as const) {
        for (const request of [{ method: "HEAD" }, missing]) {
          const response = await image(name, asset, {}, request);
          expect(response.status, name).toBe(404);
          expect(response.headers.get("cache-control"), name).toBe(
            "private, no-cache",
          );
        }
      }

      await expect(reads()).resolves.toBe(0);
      const shown = await image("admin", asset, {}, { query: "?variant=w320" });
      expect(shown.status).toBe(200);
      await expect(reads()).resolves.toBe(1);
    });

    it("opens to a live grant as an image and closes when the grant ends", async () => {
      const asset = await uploaded();
      const { admin, finance } = calls.people;
      const grant = grantId(await calls.must(finance, calls.request(id.pK)));
      await refused("finance", asset);
      await calls.must(admin, calls.decide(grant, true));
      expect((await image("finance", asset)).status).toBe(200);
      await expect(calls.photoReads()).resolves.toEqual([
        expect.objectContaining({
          membership_id: id.mF,
          access_basis: "requested",
          grant_id: grant,
        }),
      ]);
      await calls.must(admin, calls.end(grant));
      await refused("finance", asset);
    });

    it("closes a replaced and a removed photo to everybody at once", async () => {
      const first = await uploaded();
      const second = await uploaded();
      expect(second).not.toBe(first);
      await refused("admin", first);
      expect((await image("admin", second)).status).toBe(200);

      await signIn("admin");

      const removed = await removePhoto(
        new NextRequest(address, {
          method: "DELETE",
          headers: { ...scoped("admin"), "content-type": "application/json" },
          body: JSON.stringify({ reason: "No longer needed" }),
        }),
        worker,
      );

      expect(removed.status).toBe(200);
      await refused("admin", second);
      await expect(photoId()).resolves.toBeNull();
    });

    it("keeps the four-key reveal answer unless the caller asks for the photo, and refuses bad flags without recording a read", async () => {
      const asset = await uploaded();
      await signIn("admin");

      const legacy = await reveal(
        new NextRequest("https://core.example.test/api/admin/x", {
          method: "POST",
          headers: { ...scoped("admin"), "content-type": "application/json" },
          body: JSON.stringify({ reason: "Visa paperwork" }),
        }),
        { params: Promise.resolve({ partyId: id.pK }) },
      );

      expect(legacy.status).toBe(200);
      const legacyBody = readRow(await legacy.json());
      expect(Object.keys(legacyBody).toSorted()).toEqual([
        "legal_name",
        "party_id",
        "precise_location",
        "real_country",
      ]);

      const withPhoto = await reveal(
        new NextRequest(
          "https://core.example.test/api/admin/x?includePhoto=1",
          {
            method: "POST",
            headers: { ...scoped("admin"), "content-type": "application/json" },
            body: JSON.stringify({ reason: "Visa paperwork" }),
          },
        ),
        { params: Promise.resolve({ partyId: id.pK }) },
      );

      expect(withPhoto.status).toBe(200);
      expect(readRow(await withPhoto.json())).toMatchObject({
        ...IDENTITY,
        real_photo_asset_id: asset,
      });

      const beforeBad = readInteger(
        readColumn(
          (
            await db.query(
              "select count(*)::int as n from private.sensitive_read_audit where origin = 'reveal_worker_identity'",
            )
          ).rows[0],
          "n",
        ),
      );

      for (const query of [
        "?includePhoto=0",
        "?includePhoto=1&includePhoto=1",
      ]) {
        const bad = await reveal(
          new NextRequest(`https://core.example.test/api/admin/x${query}`, {
            method: "POST",
            headers: {
              ...scoped("admin"),
              "content-type": "application/json",
            },
            body: JSON.stringify({ reason: "Visa paperwork" }),
          }),
          { params: Promise.resolve({ partyId: id.pK }) },
        );

        expect(bad.status, query).toBe(422);
      }

      expect(
        readInteger(
          readColumn(
            (
              await db.query(
                "select count(*)::int as n from private.sensitive_read_audit where origin = 'reveal_worker_identity'",
              )
            ).rows[0],
            "n",
          ),
        ),
      ).toBe(beforeBad);
    });

    it("lets nobody without Restrict publication set a photo", async () => {
      for (const name of ["finance", "care", "missionary", "donor"] as const) {
        expect((await upload(name)).status, name).toBe(403);
      }

      expect(storage.objects.size).toBe(0);
    });
  },
);
