import { afterEach, describe, expect, it, vi } from "vitest";

import { isWorkerRecordNotSetUpError } from "../../../../../../packages/database/worker-record-state";
import {
  insertDonorActivity,
  updateDonorDetails,
} from "../../../../../../apps/missionary/app/donors/donor-mutation-client";

import type { EditDonorFormValues } from "../../../../../../apps/missionary/app/donors/edit-donor-form-model";

const donorFormValues: EditDonorFormValues = {
  name: "Ada Lovelace",
  phone: "",
  mobile: "",
  work_phone: "",
  preferred_contact: "email",
  type: "Individual",
  status: "Active",
  frequency: "Monthly",
  location: "",
  website: "",
  organization: "",
  title: "",
  spouse: "",
  birthday: "",
  anniversary: "",
  notes: "",
  street: "",
  street2: "",
  city: "",
  state: "",
  zip: "",
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("donor mutation client", () => {
  it("posts donor activities through the missionary API boundary", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ ok: true }), { status: 201 }),
      );

    vi.stubGlobal("fetch", fetchMock);

    const result = await insertDonorActivity({
      donorId: "donor-1",
      activityType: "call",
      note: "Left voicemail",
    });

    expect(result).toEqual({ ok: true });
    expect(fetchMock).toHaveBeenCalledExactlyOnceWith(
      "/api/missionary/donors/donor-1/activities",
      expect.objectContaining({
        method: "POST",
        cache: "no-store",
        credentials: "same-origin",
        body: JSON.stringify({
          activityType: "call",
          note: "Left voicemail",
        }),
      }),
    );
    expect(
      Object.fromEntries(new Headers(fetchMock.mock.calls[0]?.[1]?.headers)),
    ).toEqual({
      "content-type": "application/json",
    });
  });

  it("returns API error messages for donor detail updates (the form sends no e-mail: fix round F17)", async () => {
    const send = vi.fn<typeof fetch>().mockResolvedValueOnce(
      new Response(JSON.stringify({ error: "Donor relationship not found" }), {
        status: 404,
      }),
    );

    vi.stubGlobal("fetch", send);

    const result = await updateDonorDetails({
      donorId: "donor-1",
      value: donorFormValues,
    });

    expect(send).toHaveBeenCalledExactlyOnceWith(
      "/api/missionary/donors/donor-1",
      expect.objectContaining({
        method: "PATCH",
        body: JSON.stringify(donorFormValues),
        cache: "no-store",
      }),
    );
    expect(result).toEqual({
      ok: false,
      error: "Donor relationship not found",
      status: 404,
    });
  });

  it("keeps a refusal's status and code, so the page can tell the not-set-up answer from any other (WP7 1d, issue 2835 item 2; red: the code is dropped)", async () => {
    const send = vi.fn<typeof fetch>(async () =>
      Response.json(
        {
          error:
            "Your sign-in isn’t connected to a worker record in this organization yet.",
          code: "WORKER_RECORD_NOT_SET_UP",
        },
        { status: 409 },
      ),
    );

    vi.stubGlobal("fetch", send);

    for (const result of [
      await insertDonorActivity({
        donorId: "donor-1",
        activityType: "note",
        note: "Called",
      }),
      await updateDonorDetails({ donorId: "donor-1", value: donorFormValues }),
    ]) {
      expect(result).toMatchObject({
        ok: false,
        status: 409,
        code: "WORKER_RECORD_NOT_SET_UP",
      });
      expect(isWorkerRecordNotSetUpError(result)).toBe(true);
    }

    expect(send.mock.calls.map(([path, init]) => [path, init?.method])).toEqual(
      [
        ["/api/missionary/donors/donor-1/activities", "POST"],
        ["/api/missionary/donors/donor-1", "PATCH"],
      ],
    );
  });
});
