import { isText } from "../../../../../packages/auth/guards";
import { describe, expect, it, vi } from "vitest";

import { createGivingConfigHandler } from "../../../../../packages/api/src/donate/guest/config-handler";
import type { GivingConfigDeps } from "../../../../../packages/api/src/donate/guest/config-handler";

const FUND = "11111111-1111-4111-8111-111111111111";
const UNAVAILABLE = { error: "giving_unavailable" };

function request(payload: unknown, host = "give.example.test") {
  return new Request(`https://${host}/api/checkout/config`, {
    method: "POST",
    headers: { host, "content-type": "application/json" },
    body: isText(payload) ? payload : JSON.stringify(payload),
  });
}

function setup(
  over: Partial<GivingConfigDeps> & {
    rows?: unknown;
    error?: { code?: string; message: string } | null;
  } = {},
) {
  const rpc = vi.fn(async () => ({
    data:
      over.rows === undefined
        ? [{ connected_account_id: "acct_alpha1", way_back_host: null }]
        : over.rows,
    error: over.error ?? null,
  }));

  const deps: GivingConfigDeps = {
    enabled: () => true,
    publishableKey: () => "pk_test_51abc",
    rpc: () => rpc,
    ...over,
  };

  return { handler: createGivingConfigHandler(deps), rpc };
}

describe("AL-2681 PR 2a: the anonymous config read's route (W8-R18) (D-18, AL-2681 PR 2b: it says which surface asks and answers the way back)", () => {
  it("answers exactly the publishable key and the connected account for an admitted host and its targets", async () => {
    const s = setup();
    const res = await s.handler(request({ targets: [{ fundId: FUND }] }));
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({
      publishableKey: "pk_test_51abc",
      connectedAccountId: "acct_alpha1",
      wayBackHost: null,
      recipientName: null,
    });
    expect(s.rpc).toHaveBeenCalledWith("checkout_giving_config_with_terms", {
      p_host: "give.example.test",
      p_targets: [{ fund_id: FUND }],
      p_surface: "website",
      p_source_site: null,
    });
  });

  it("every other case is the same generic unavailable: switch off, no key, a live key, no database, no row, an error, two rows, a malformed body", async () => {
    const cases: [string, ReturnType<typeof setup>, unknown][] = [
      [
        "switch off",
        setup({ enabled: () => false }),
        { targets: [{ fundId: FUND }] },
      ],
      [
        "no key",
        setup({ publishableKey: () => undefined }),
        { targets: [{ fundId: FUND }] },
      ],
      [
        "a live key",
        setup({ publishableKey: () => "pk_live_51abc" }),
        { targets: [{ fundId: FUND }] },
      ],
      [
        "no database",
        setup({ rpc: () => null }),
        { targets: [{ fundId: FUND }] },
      ],
      ["no row", setup({ rows: [] }), { targets: [{ fundId: FUND }] }],
      [
        "an error",
        setup({
          rows: [{ connected_account_id: "acct_alpha1" }],
          error: { message: "boom" },
        }),
        { targets: [{ fundId: FUND }] },
      ],
      [
        "two rows",
        setup({
          rows: [
            { connected_account_id: "acct_a" },
            { connected_account_id: "acct_b" },
          ],
        }),
        { targets: [{ fundId: FUND }] },
      ],
      [
        "a malformed account",
        setup({ rows: [{ connected_account_id: "nope" }] }),
        { targets: [{ fundId: FUND }] },
      ],
      ["no targets", setup(), { targets: [] }],
      ["a malformed target", setup(), { targets: [{ fundId: "x" }] }],
      ["not json", setup(), "nope"],
    ];

    for (const [label, s, payload] of cases) {
      const res = await s.handler(request(payload));
      expect(res.status, label).toBe(503);
      await expect(res.json(), label).resolves.toEqual(UNAVAILABLE);
    }
  });

  it("takes the host only from Host: a forwarded host, the front's host, a tenant header, a name-tenant header and Origin change nothing (outcome 2 of 27 November)", async () => {
    const s = setup();
    await s.handler(
      new Request("https://give.example.test/api/checkout/config", {
        method: "POST",
        headers: {
          host: "give.example.test",
          "content-type": "application/json",
          "x-forwarded-host": "other.example.test",
          "x-asym-front-host": "other.example.test",
          "x-asym-tenant": "66666666-6666-4666-8666-666666666666",
          "x-asym-name-tenant": "66666666-6666-4666-8666-666666666666",
          origin: "https://other.example.test",
        },
        body: JSON.stringify({
          targets: [{ fundId: FUND }],
          host: "other.example.test",
          tenantId: "66666666-6666-4666-8666-666666666666",
        }),
      }),
    );
    expect(s.rpc).toHaveBeenCalledWith("checkout_giving_config_with_terms", {
      p_host: "give.example.test",
      p_targets: [{ fund_id: FUND }],
      p_surface: "website",
      p_source_site: null,
    });
  });

  it("F6 (a): a throw from reading the switch or the publishable key, or from making the database client (the confirmation's finding 3), is the same generic unavailable", async () => {
    for (const over of [
      {
        enabled: () => {
          throw new Error("environment unreadable");
        },
      },
      {
        publishableKey: () => {
          throw new Error("environment unreadable");
        },
      },
      {
        rpc: () => {
          throw new Error(
            "Invalid supabaseUrl: Must be a valid HTTP or HTTPS URL.",
          );
        },
      },
    ] satisfies Partial<GivingConfigDeps>[]) {
      const s = setup(over);
      const res = await s.handler(request({ targets: [{ fundId: FUND }] }));
      expect(res.status).toBe(503);
      await expect(res.json()).resolves.toEqual(UNAVAILABLE);
      expect(s.rpc).not.toHaveBeenCalled();
    }
  });

  it("asks nothing of the database while the switch is off", async () => {
    const s = setup({ enabled: () => false });
    await s.handler(request({ targets: [{ fundId: FUND }] }));
    expect(s.rpc).not.toHaveBeenCalled();
  });
});

describe("AL-2681 part C item 48: the config read names the recipient the database admitted, and nothing more", () => {
  const row = (recipient: unknown) => [
    {
      connected_account_id: "acct_alpha1",
      way_back_host: null,
      recipient_name: recipient,
    },
  ];

  it("answers the recipient's public name the database gave, or null when it gave none", async () => {
    const named = setup({ rows: row("Field Team North") });
    const res = await named.handler(request({ targets: [{ fundId: FUND }] }));
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({
      publishableKey: "pk_test_51abc",
      connectedAccountId: "acct_alpha1",
      wayBackHost: null,
      recipientName: "Field Team North",
    });
    const unnamed = setup({ rows: row(null) });
    await expect(
      (
        await unnamed.handler(request({ targets: [{ missionaryId: FUND }] }))
      ).json(),
    ).resolves.toMatchObject({ recipientName: null });
  });

  it("a refusal is byte for byte the refusal of before: no name, no account, whatever id was asked", async () => {
    for (const targets of [[{ missionaryId: FUND }], [{ fundId: FUND }]]) {
      const res = await setup({ rows: [] }).handler(request({ targets }));
      expect(res.status).toBe(503);
      await expect(res.text()).resolves.toBe(JSON.stringify(UNAVAILABLE));
    }
  });

  it("a name that is not a string is never shown: the read is unavailable", async () => {
    for (const recipient of [7, { name: "x" }]) {
      const res = await setup({ rows: row(recipient) }).handler(
        request({ targets: [{ fundId: FUND }] }),
      );

      expect(res.status, JSON.stringify(recipient)).toBe(503);
      await expect(res.json()).resolves.toEqual(UNAVAILABLE);
    }
  });
});

describe("AL-2681 part C fix round F6: an over-long name never takes the giving page down", () => {
  it("a name over 300 characters, or an empty one, is treated as absent: the answer is 200 and names no one", async () => {
    for (const recipient of ["x".repeat(301), "y".repeat(5000), ""]) {
      const res = await setup({
        rows: [
          {
            connected_account_id: "acct_alpha1",
            way_back_host: null,
            recipient_name: recipient,
          },
        ],
      }).handler(request({ targets: [{ missionaryId: FUND }] }));

      expect(res.status, String(recipient.length)).toBe(200);
      await expect(res.json()).resolves.toEqual({
        publishableKey: "pk_test_51abc",
        connectedAccountId: "acct_alpha1",
        wayBackHost: null,
        recipientName: null,
      });
    }
  });

  it("a name of exactly 300 characters is shown", async () => {
    const name = "z".repeat(300);

    const res = await setup({
      rows: [
        {
          connected_account_id: "acct_alpha1",
          way_back_host: null,
          recipient_name: name,
        },
      ],
    }).handler(request({ targets: [{ missionaryId: FUND }] }));

    await expect(res.json()).resolves.toMatchObject({ recipientName: name });
  });
});

describe("AL-2681 part C item zero, item 69: a recipient's name with a control character is never shown", () => {
  const answer = (recipient: string) =>
    setup({
      rows: [
        {
          connected_account_id: "acct_alpha1",
          way_back_host: null,
          recipient_name: recipient,
        },
      ],
    }).handler(request({ targets: [{ missionaryId: FUND }] }));

  it.each([
    ["a NUL", "Field\u0000Team"],
    ["a bell", "Field\u0007Team"],
    ["an escape", "Field\u001B[31mTeam"],
    ["a line feed", "Field\nTeam"],
    ["a tab", "Field\tTeam"],
    ["a delete", "Field\u007FTeam"],
    ["a C1 next-line", "Field\u0085Team"],
    ["a right-to-left override", "Field\u202ETeam"],
    ["a left-to-right isolate", "Field\u2066Team"],
    ["a right-to-left mark", "Field\u200FTeam"],
    ["an Arabic letter mark (fix round F4)", "Field\u061CTeam"],
    ["a line separator (fix round F4)", "Field\u2028Team"],
    ["a paragraph separator (fix round F4)", "Field\u2029Team"],
    ["only spaces", "   "],
    ["only a no-break space", " "],
  ])("%s: the answer names no one", async (_label, recipient) => {
    const response = await answer(recipient);
    await expect(response.json()).resolves.toMatchObject({
      recipientName: null,
    });
  });

  it("rejects control and bidi characters in a fund target's f.name too (WP8d PR 1, item 69)", async () => {
    for (const badName of [
      "General\u202EFund",
      "General\u0007Fund",
      "General\u2028Fund",
      "   \u00A0  ",
    ]) {
      const res = await setup({
        rows: [
          {
            connected_account_id: "acct_alpha1",
            way_back_host: null,
            recipient_name: badName,
          },
        ],
      }).handler(request({ targets: [{ fundId: FUND }] }));

      expect(res.status).toBe(200);
      await expect(res.json()).resolves.toMatchObject({ recipientName: null });
    }

    const ok = await setup({
      rows: [
        {
          connected_account_id: "acct_alpha1",
          way_back_host: null,
          recipient_name: "General Ministry Fund",
        },
      ],
    }).handler(request({ targets: [{ fundId: FUND }] }));

    expect(ok.status).toBe(200);
    await expect(ok.json()).resolves.toMatchObject({
      recipientName: "General Ministry Fund",
    });
  });

  it.each([
    ["accents", "Équipe Nørd"],
    ["an apostrophe and a hyphen", "O'Brien-Smith Family"],
    ["a script other than Latin", "Команда Север"],
    ["an Arabic name (fix round F4)", "فريق الشمال"],
  ])(
    "%s: the name is shown as the database gave it",
    async (_label, recipient) => {
      const response = await answer(recipient);
      await expect(response.json()).resolves.toMatchObject({
        recipientName: recipient,
      });
    },
  );
});
