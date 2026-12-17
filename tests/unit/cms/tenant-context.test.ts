import {
  BasePayload,
  createPayloadRequest,
} from "../../../apps/admin/node_modules/payload/dist/index.js";
import { beforeAll, describe, expect, it } from "vitest";

type Module =
  typeof import("../../../apps/admin/src/cms/access/tenant-context");

let tenantContext: Module;
const payload = new BasePayload();

function request(user: ReturnType<typeof userFixture> | null) {
  return createPayloadRequest({ payload, user });
}

beforeAll(async () => {
  payload.config = await (
    await import("../../../apps/admin/payload.config")
  ).default;
  tenantContext =
    await import("../../../apps/admin/src/cms/access/tenant-context");
});

const TENANT = "00000000-0000-4000-8000-000000000101";

const userFixture = (staffRole: string | null, isTenantAdmin = false) => ({
  id: "00000000-0000-4000-8000-0000000000a1",
  collection: "principal-links",
  tenantId: TENANT,
  assignmentId: "00000000-0000-4000-8000-000000000201",
  staffRole,
  isTenantAdmin,
});

describe("tenant-context: the actor Web Studio acts for (D-18: WP6 part 2b replaces the CMS tenant document and role with the assignment's tenant UUID, sub-role and admin flag)", () => {
  it("returns an unauthenticated context without req.user", async () => {
    expect(tenantContext.getTenantContext(await request(null))).toEqual({
      isAuthenticated: false,
      userId: null,
      tenantId: null,
      assignmentId: null,
      staffRole: null,
      isTenantAdmin: false,
    });
  });

  it("reads the tenant UUID, the row, the sub-role and the admin flag", async () => {
    expect(
      tenantContext.getTenantContext(
        await request(userFixture("development", true)),
      ),
    ).toEqual({
      isAuthenticated: true,
      userId: userFixture("development").id,
      tenantId: TENANT,
      assignmentId: userFixture("development").assignmentId,
      staffRole: "development",
      isTenantAdmin: true,
    });
  });

  it("knows an actor only from a principal-links user, and only one holding web_studio.edit may edit", async () => {
    expect(
      tenantContext.readCmsActor(
        await request({
          ...userFixture("development"),
          collection: "cms-users",
        }),
      ),
    ).toBeNull();

    for (const role of [
      "development",
      "finance",
      "hr",
      "member_care",
      "mobilizer",
    ]) {
      expect(
        tenantContext.readEditingActor(await request(userFixture(role)))
          ?.tenantId,
        role,
      ).toBe(TENANT);
    }

    expect(
      tenantContext.readEditingActor(await request(userFixture(null))),
    ).toBeNull();
    expect(
      tenantContext.readEditingActor(await request(userFixture(null, true))),
    ).toBeNull();
  });

  it("admits web_studio.publish only for development staff or tenant admins", async () => {
    expect(
      tenantContext.readPublishingActor(
        await request(userFixture("development")),
      )?.tenantId,
    ).toBe(TENANT);
    expect(
      tenantContext.readPublishingActor(
        await request(userFixture("finance", true)),
      )?.tenantId,
    ).toBe(TENANT);

    for (const role of ["finance", "hr", "member_care", "mobilizer", null]) {
      expect(
        tenantContext.readPublishingActor(await request(userFixture(role))),
        String(role),
      ).toBeNull();
    }
  });
});
