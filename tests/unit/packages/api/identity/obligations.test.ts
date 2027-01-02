import type { Json } from "@asym/database/types";
import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";

import { runIdentityWork } from "../../../../../packages/api/src/identity/obligations";

const user = randomUUID();
const tenant = randomUUID();
const target = `avatars/${tenant}/${user}/`;
const photo = `${target}folder/photo.png`;

const login = {
  obligation_id: randomUUID(),
  lease: randomUUID(),
  kind: "soft_delete_login",
  user_id: user,
  tenant_id: null,
  bucket: null,
  target: null,
};

const images = {
  ...login,
  kind: "remove_images",
  tenant_id: tenant,
  target,
  bucket: "profiles",
};

const reason = "private detail from provider";

function service(claims: Json[] = [login]) {
  return {
    retryStops: vi.fn(async () => ({ stopped: 2, open: 1 })),
    claim: vi.fn(async () => claims),
    finish: vi.fn(
      async (_id: string, _lease: string, _reason: string | null) => "done",
    ),
    imageKeys: vi.fn(async () => [photo]),
    remove: vi.fn(async () => ({ error: null })),
    deleteUser: vi.fn(async () => ({ error: null })),
    updateUserById: vi.fn(async () => ({ error: null })),
  };
}

describe("following up on closures, erasures and locks", () => {
  it("soft deletes only, serializes counts only, and asks the ledger to verify the result", async () => {
    const backend = service();
    const result = await runIdentityWork(backend);
    expect(backend.claim).toHaveBeenCalledWith(
      ["soft_delete_login", "ban_login", "remove_images"],
      expect.any(Number),
    );
    expect(backend.deleteUser).toHaveBeenCalledWith(user, true);
    expect(backend.updateUserById).not.toHaveBeenCalled();
    expect(backend.finish).toHaveBeenCalledWith(
      login.obligation_id,
      login.lease,
      null,
    );
    expect(result).toEqual({
      done: 1,
      open: 0,
      lost: 0,
      stopped: 2,
      stopsOpen: 1,
    });
  });

  it("keeps a locked login and requests a ban longer than the database minimum", async () => {
    const backend = service([{ ...login, kind: "ban_login" }]);
    await runIdentityWork(backend);
    expect(backend.deleteUser).not.toHaveBeenCalled();
    expect(backend.updateUserById).toHaveBeenCalledWith(user, {
      ban_duration: "876000h",
    });
  });

  it("can confirm a lost response and never copies provider error text", async () => {
    const backend = service();
    backend.deleteUser.mockRejectedValueOnce(new Error(reason));
    await expect(runIdentityWork(backend)).resolves.toMatchObject({ done: 1 });
    expect(backend.finish).toHaveBeenCalledWith(
      login.obligation_id,
      login.lease,
      "auth_unavailable",
    );
  });

  it.each([
    ["open", "open"],
    ["lease_lost", "lost"],
  ] as const)(
    "provider success cannot override the database's %s",
    async (outcome, count) => {
      const backend = service();
      backend.finish.mockResolvedValueOnce(outcome);
      await expect(runIdentityWork(backend)).resolves.toMatchObject({
        done: 0,
        [count]: 1,
      });
    },
  );

  it("removes only the keys selected for this lease, including nested objects", async () => {
    const backend = service([images]);
    await runIdentityWork(backend);
    expect(backend.imageKeys).toHaveBeenCalledWith(
      images.obligation_id,
      images.lease,
    );
    expect(backend.remove).toHaveBeenCalledWith("profiles", [photo]);
    expect(backend.deleteUser).not.toHaveBeenCalled();
  });

  it("checks completion when there are no images left after an interrupted attempt", async () => {
    const backend = service([images]);
    backend.imageKeys.mockResolvedValueOnce([]);
    await expect(runIdentityWork(backend)).resolves.toMatchObject({ done: 1 });
    expect(backend.remove).not.toHaveBeenCalled();
  });

  it.each([
    `avatars/${randomUUID()}/${user}/other.jpg`,
    `${target}../a`,
    `${target}/`,
    `${target}a/./b`,
  ])(
    "refuses a batch containing an unrelated or ambiguous key %s",
    async (unsafe) => {
      const backend = service([images]);
      backend.imageKeys.mockResolvedValueOnce([photo, unsafe]);
      backend.finish.mockResolvedValueOnce("open");
      await expect(runIdentityWork(backend)).resolves.toMatchObject({
        open: 1,
      });
      expect(backend.remove).not.toHaveBeenCalled();
      expect(backend.finish).toHaveBeenCalledWith(
        images.obligation_id,
        images.lease,
        "storage_unavailable",
      );
    },
  );

  it.each([
    { ...images, bucket: "receipts" },
    { ...images, target: `avatars/${tenant}/${randomUUID()}/` },
    { ...images, tenant_id: randomUUID() },
    { ...images, bucket: "document-uploads" },
    { ...login, kind: "stop_old_gift" },
    { ...login, lease: null },
    { ...login, user_id: null },
  ])("rejects a malformed claim before taking any action", async (bad) => {
    const backend = service([login, bad]);
    await expect(runIdentityWork(backend)).rejects.toThrow(
      "identity_claim_failed",
    );
    expect(backend.deleteUser).not.toHaveBeenCalled();
    expect(backend.remove).not.toHaveBeenCalled();
    expect(backend.finish).not.toHaveBeenCalled();
  });

  it("does not abandon the next lease after a finish outage or return personal details", async () => {
    const backend = service([
      login,
      { ...images, obligation_id: randomUUID(), lease: randomUUID() },
    ]);

    backend.finish.mockRejectedValueOnce(new Error(reason));
    await expect(runIdentityWork(backend)).rejects.toThrow(
      /^identity_finish_failed$/,
    );
    expect(backend.finish).toHaveBeenCalledTimes(2);
    expect(backend.remove).toHaveBeenCalledOnce();
  });

  it("follows through on accounts while a gift retry is unavailable", async () => {
    const backend = service();
    backend.retryStops.mockRejectedValueOnce(new Error(reason));
    await expect(runIdentityWork(backend)).rejects.toThrow(
      /^identity_stops_failed$/,
    );
    expect(backend.finish).toHaveBeenCalledOnce();
  });
});
