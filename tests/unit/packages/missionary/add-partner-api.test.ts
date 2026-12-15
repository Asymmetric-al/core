import {
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  addPartner,
  AddPartnerRefused,
} from "../../../../packages/missionary/components/add-partner-api";

const send = vi.fn<typeof fetch>();

const KEY = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ADDED = { donorId: "d-1", partyId: "p-1", duplicate: false };

let serial = 0;

function values() {
  serial += 1;

  return {
    name: `Key Partner ${serial}`,
    phone: "",
    type: "Individual" as const,
    frequency: "Monthly" as const,
    location: "Kampala",
  };
}

function answer(status: number, body: unknown = ADDED, raw?: string) {
  return new Response(raw ?? JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function keyOf(call: number) {
  const mockCall = send.mock.calls[call];
  assert.isDefined(mockCall);
  const [path, init] = mockCall;
  assert.isDefined(init);
  expect(path).toBe("/api/missionary/donors");
  expect(init).toMatchObject({
    method: "POST",
    cache: "no-store",
    credentials: "same-origin",
  });

  return new Headers(init.headers).get("Idempotency-Key");
}

describe("the Add Partner submission key in the browser (AL-2678 WP5 rest, fix round F1 rule 6 and F12)", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", send.mockReset());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it.each([200, 201])(
    "drops the key after a %i: the next press with the same details is a new submission",
    async (status) => {
      const partner = values();
      send.mockResolvedValueOnce(answer(status));
      send.mockResolvedValueOnce(answer(201));
      await addPartner(partner);
      await addPartner(partner);
      expect(keyOf(0)).toMatch(KEY);
      expect(keyOf(1)).not.toBe(keyOf(0));
    },
  );

  it.each([400, 403, 409])(
    "drops the key after a %i, which wrote nothing (red: the key is kept)",
    async (status) => {
      const partner = values();
      send.mockResolvedValueOnce(answer(status, { error: "refused" }));
      send.mockResolvedValueOnce(answer(201));
      await expect(addPartner(partner)).rejects.toBeInstanceOf(
        AddPartnerRefused,
      );
      await addPartner(partner);
      expect(keyOf(1)).not.toBe(keyOf(0));
    },
  );

  it.each([500, 502])(
    "keeps the key after a %i: the retry is the same submission",
    async (status) => {
      const partner = values();
      send.mockResolvedValueOnce(answer(status, { error: "failed" }));
      send.mockResolvedValueOnce(answer(200, { ...ADDED, duplicate: true }));
      await expect(addPartner(partner)).rejects.toBeInstanceOf(
        AddPartnerRefused,
      );
      await addPartner(partner);
      expect(keyOf(1)).toBe(keyOf(0));
    },
  );

  it.each([
    ["a body that is not JSON", () => answer(201, undefined, "<html>busy")],
    ["a body without the stored partner", () => answer(201, { ok: true })],
    [
      "a body with an empty donor id (fix round F7 of 2859; red: key dropped)",
      () => answer(201, { ...ADDED, donorId: "" }),
    ],
    [
      "a body with an empty Party id (fix round F7 of 2859; red: key dropped)",
      () => answer(201, { ...ADDED, partyId: "" }),
    ],
    ["a null body", () => answer(201, null)],
    [
      "a body whose read fails",
      () => {
        const broken = answer(201);
        vi.spyOn(broken, "json").mockRejectedValueOnce(
          new TypeError("network error"),
        );

        return broken;
      },
    ],
  ] as const)(
    "keeps the key after a 2xx with %s: the retry is the same submission and makes no second partner (WP5 rest 2 item zero (d); red: a new key)",
    async (_case, broken) => {
      const partner = values();
      send.mockResolvedValueOnce(broken());
      send.mockResolvedValueOnce(answer(200, { ...ADDED, duplicate: true }));
      await expect(addPartner(partner)).rejects.toBeInstanceOf(Error);
      await expect(addPartner(partner)).resolves.toEqual({
        ...ADDED,
        duplicate: true,
      });
      expect(keyOf(0)).toMatch(KEY);
      expect(keyOf(1)).toBe(keyOf(0));
    },
  );

  it("keeps the key after a network failure", async () => {
    const partner = values();
    send.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    send.mockResolvedValueOnce(answer(200, { ...ADDED, duplicate: true }));
    await expect(addPartner(partner)).rejects.toBeInstanceOf(TypeError);
    await addPartner(partner);
    expect(keyOf(1)).toBe(keyOf(0));
  });

  it("two submissions of one intent at once share one request, and its answer (F12; red: two requests, the second's answer able to make a second partner)", async () => {
    const partner = values();
    let release!: (response: Response) => void;
    send.mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          release = resolve;
        }),
    );
    const first = addPartner(partner);
    const second = addPartner({ ...partner, name: ` ${partner.name}  ` });
    release(answer(201));
    await expect(first).resolves.toEqual(ADDED);
    await expect(second).resolves.toEqual(ADDED);
    expect(send).toHaveBeenCalledOnce();
  });

  it("two submissions of one intent at once whose shared answer is lost both fail, and the retry keeps the key (F12)", async () => {
    const partner = values();
    let lose!: (error: Error) => void;
    send.mockImplementationOnce(
      () =>
        new Promise<Response>((_resolve, reject) => {
          lose = reject;
        }),
    );
    send.mockResolvedValueOnce(answer(200, { ...ADDED, duplicate: true }));
    const first = addPartner(partner);
    const second = addPartner(partner);
    lose(new TypeError("Failed to fetch"));
    await expect(first).rejects.toBeInstanceOf(TypeError);
    await expect(second).rejects.toBeInstanceOf(TypeError);
    await addPartner(partner);
    expect(send).toHaveBeenCalledTimes(2);
    expect(keyOf(1)).toBe(keyOf(0));
  });
});
