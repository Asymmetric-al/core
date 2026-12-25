import { describe, expect, it } from "vitest";

import {
  MESSAGE_CENSUS_ROWS,
  NONPRODUCTION_CLASSES,
} from "../../../scripts/lib/message-census-rows.mts";
import type {
  CensusRow,
  NonproductionClass,
} from "../../../scripts/lib/message-census-rows.mts";
import {
  closeMessageCensus,
  renderReport,
  trackedTree,
} from "../../../scripts/verify/message-census.mts";

const TODAY = "2026-12-25";

const BASE = {
  "packages/email/package.json": JSON.stringify({
    name: "@asym/email",
    exports: { ".": "./index.ts" },
  }),
  "packages/api/package.json": JSON.stringify({
    name: "@asym/api",
    exports: { "./email/*": "./src/email/*.ts" },
  }),
  "packages/email/sdk.ts": `
    import { Resend } from "resend";
    export function createClient(key: string) { return new Resend(key); }
  `,
  "packages/email/send.ts": `
    import { createClient } from "./sdk";
    export function sendEmail(key: string) { return createClient(key).emails.send({}); }
  `,
  "packages/email/index.ts": `export { sendEmail } from "./send";`,
  "packages/api/src/email/gateway-core.ts": `
    import { sendEmail } from "@asym/email";
    export function deliverMail() { return sendEmail("key"); }
  `,
};

const ROWS: CensusRow[] = [
  {
    id: "RUN-001",
    place: "The provider adapter",
    anchors: [
      { file: "packages/email/sdk.ts", symbol: "createClient" },
      { file: "packages/email/send.ts", symbol: "sendEmail" },
    ],
    owner: "Email",
    disposition: "not_a_message",
    closure: { state: "open", action: "Keep it behind the gateway." },
  },
  {
    id: "RUN-002",
    place: "The gateway",
    anchors: [
      { file: "packages/api/src/email/gateway-core.ts", symbol: "deliverMail" },
    ],
    owner: "Email",
    disposition: "not_a_message",
    closure: { state: "open", action: "Keep it as the one way out." },
  },
];

const CLASSES: NonproductionClass[] = [
  {
    class: "nonproduction_test_fixture",
    pattern: String.raw`^tests/|\.test\.`,
    owner: "Email",
    reviewedAt: "2026-12-25",
    reviewTrigger: "A production import of a test file.",
    reviewReason: "Tests call the mail code with stand-ins.",
  },
];

function treeOf(sources: Record<string, string>, order?: string[]) {
  return {
    files: order ?? Object.keys(sources),
    read: (file: string) => sources[file] ?? "",
  };
}

function close(
  extra: Record<string, string> = {},
  rows: readonly CensusRow[] = ROWS,
  classes: readonly NonproductionClass[] = CLASSES,
) {
  return closeMessageCensus({
    tree: treeOf({ ...BASE, ...extra }),
    rows,
    classes,
    today: TODAY,
  });
}

function problems(...input: Parameters<typeof close>) {
  return close(...input).problems.join("\n");
}

function rowWith(change: Partial<CensusRow>): CensusRow[] {
  return ROWS.map((row) =>
    row.id === "RUN-002" ? { ...row, ...change } : row,
  );
}

describe("a place that no row names", () => {
  it("passes when every place has its row", () => {
    expect(close().problems).toStrictEqual([]);
  });

  it.each([
    [
      "a new client",
      "packages/api/src/a.ts",
      `import { Resend } from "resend"; export function notify() { return new Resend("k"); }`,
    ],
    [
      "a client under another name",
      "apps/admin/lib/a.ts",
      `import { Resend as Post } from "resend"; export const notify = () => new Post("k");`,
    ],
    [
      "a client loaded at run time",
      "apps/admin/lib/a.ts",
      `export async function notify() { const { Resend } = await import("resend"); return new Resend("k"); }`,
    ],
    [
      "a required client",
      "scripts/a.cjs",
      `const notify = () => new (require("resend").Resend)("k");`,
    ],
    [
      "a wrapper package",
      "apps/admin/src/a.ts",
      `import { resendAdapter } from "@payloadcms/email-resend"; export function notify() { return resendAdapter({}); }`,
    ],
    [
      "another mail package",
      "apps/admin/src/a.ts",
      `import mailer from "nodemailer"; export function notify() { return mailer.createTransport({}); }`,
    ],
    [
      "a caller of the gateway",
      "packages/api/src/a.ts",
      `import { deliverMail } from "./email/gateway-core"; export async function notify() { await deliverMail(); }`,
    ],
    [
      "a caller through a package path",
      "apps/admin/src/a.ts",
      `import * as gateway from "@asym/api/email/gateway-core"; export function notify() { return gateway.deliverMail(); }`,
    ],
    [
      "a direct call to the provider's address",
      "packages/api/src/a.ts",
      `export function notify(id: string) { return fetch(\`https://api.resend.com/emails/\${id}\`); }`,
    ],
    [
      "a call on a mailer that was handed over",
      "apps/admin/src/a.ts",
      `export function notify(req: any) { return req.payload.sendEmail({}); }`,
    ],
    [
      "a new reader of the old queue",
      "packages/api/src/a.ts",
      `export function notify(db: any) { return db.from("notification_queue").select("id"); }`,
    ],
    [
      "a reader that takes the table from a constant",
      "packages/api/src/a.ts",
      `const TABLE = "email_events"; export function notify(db: any) { return db.from(TABLE).select("id"); }`,
    ],
  ])("fails for %s", (_name, file, source) => {
    const text = problems({ [file]: source });

    expect(text).toContain(file);
    expect(text).toContain("`notify`");
    expect(text).toContain('id: "RUN-003"');
  });

  it("follows a send function through a re-export under another name", () => {
    const text = problems({
      "packages/api/src/mail/inner.ts": `export { sendEmail as post } from "@asym/email";`,
      "packages/api/src/mail/index.ts": `export * from "./inner";`,
      "packages/api/src/a.ts": `import { post } from "./mail"; export function notify() { return post("k"); }`,
    });

    expect(text).toContain("packages/api/src/a.ts");
    expect(text).toContain("`notify`");
  });

  it("follows a default export through its file name", () => {
    const text = problems({
      "packages/api/src/poster.ts": `import { sendEmail } from "@asym/email"; export default sendEmail;`,
      "packages/api/src/a.ts": `import go from "./poster"; export function notify() { return go("k"); }`,
    });

    expect(text).toContain("packages/api/src/a.ts");
  });

  it("fails for a new route that takes the provider's events", () => {
    const text = problems({
      "packages/api/src/hook.ts": `export async function POST(request: Request) { return request.headers.get("svix-id"); }`,
      "apps/donor/app/api/mail/route.ts": `import { POST as receive } from "../../../../../packages/api/src/hook"; export const POST = receive;`,
    });

    expect(text).toContain("packages/api/src/hook.ts");
    expect(text).toContain("apps/donor/app/api/mail/route.ts");
    expect(text).toContain("`POST`");
  });

  it("fails when Supabase Auth gets its own way to send", () => {
    expect(
      problems({
        "supabase/config.toml": `[auth.hook.send_email]\nenabled = true\n`,
      }),
    ).toContain("`auth.hook.send_email`");

    expect(
      problems({
        "supabase/config.toml": `# [auth.hook.send_email]\n[auth.email.smtp]\nenabled = false\n[local_smtp]\nenabled = true\n`,
      }),
    ).toBe("");
  });

  it("leaves words in types and in plain text alone", () => {
    expect(
      problems({
        "packages/api/src/a.ts": `
          import type { Resend } from "resend";
          export type Log = Tables<"email_send_logs">;
          export const label = "Send with Resend";
          export interface Post { sendEmail: (client: Resend) => void }
        `,
      }),
    ).toBe("");
  });
});

describe("a database function that writes a mail table", () => {
  const first = "supabase/migrations/20270101000000_a.sql";
  const later = "supabase/migrations/20270102000000_b.sql";

  const writer = `
    CREATE FUNCTION public.log_mail() RETURNS void LANGUAGE sql AS $$
      INSERT INTO public.email_events (id) VALUES (1);
    $$;`;

  it("counts a new writer, and a rewritten one only once", () => {
    const text = problems({ [first]: writer });

    expect(text).toContain(first);
    expect(text).toContain("`public.log_mail`");

    const rows = rowWith({
      anchors: [
        ...(ROWS[1]?.anchors ?? []),
        { file: first, symbol: "public.log_mail" },
      ],
    });

    expect(
      problems(
        {
          [first]: writer,
          [later]: writer.replace(
            "CREATE FUNCTION",
            "CREATE OR REPLACE FUNCTION",
          ),
        },
        rows,
      ),
    ).toBe("");
  });

  it("sees a writer that a later migration edits in place", () => {
    expect(
      problems({
        [first]: `DO $edit$ DECLARE source text := pg_get_functiondef('public.apply(jsonb)'::regprocedure);
          after_text text := $new$ UPDATE public.email_send_logs l SET status = 'x'; $new$;
          BEGIN EXECUTE replace(source, 'a', after_text); END $edit$;`,
      }),
    ).toContain("`public.apply`");
  });

  it("sees an edit in place that names its function another way", () => {
    expect(
      problems({
        [first]: `DO $edit$ DECLARE target text := 'apply'; BEGIN
          EXECUTE replace(pg_get_functiondef(target::regproc), 'a', 'b UPDATE public.email_events SET id = 1'); END $edit$;`,
      }),
    ).toContain("`(module)`");
  });

  it("forgets a writer that a later migration drops", () => {
    expect(
      problems({
        [first]: writer,
        [later]: "DROP FUNCTION public.log_mail();",
      }),
    ).toBe("");
  });

  it("leaves readers, comments and rollbacks alone", () => {
    expect(
      problems({
        [first]: `
          -- UPDATE public.email_events SET id = 1;
          CREATE FUNCTION public.read_mail() RETURNS void LANGUAGE sql AS $$
            -- DELETE FROM public.email_events
            SELECT 1 FROM public.email_events;
          $$;`,
        "supabase/migrations/rollback_20270101000000_a.sql": writer,
      }),
    ).toBe("");
  });
});

describe("a row that no longer matches the code", () => {
  it("fails for a renamed file, in both directions", () => {
    const moved = "packages/api/src/email/way-out.ts";
    const { "packages/api/src/email/gateway-core.ts": gateway, ...rest } = BASE;
    const sources = { ...rest, [moved]: gateway };

    const text = closeMessageCensus({
      tree: treeOf(sources),
      rows: ROWS,
      classes: CLASSES,
      today: TODAY,
    }).problems.join("\n");

    expect(text).toContain("RUN-002");
    expect(text).toContain("packages/api/src/email/gateway-core.ts");
    expect(text).toContain(moved);
  });

  it("accepts a missing anchor only on a closed row", () => {
    const gone: CensusRow = {
      id: "RUN-003",
      place: "Old notices",
      anchors: [{ file: "packages/api/src/old.ts", symbol: "sendOld" }],
      owner: "Finance",
      disposition: "remove_or_retire",
      closure: { state: "done", action: "Removed.", commit: "a".repeat(40) },
    };

    expect(problems({}, [...ROWS, gone])).toBe("");

    expect(
      problems({}, [
        ...ROWS,
        { ...gone, closure: { state: "open", action: "Remove it." } },
      ]),
    ).toContain("`sendOld`");

    expect(
      problems(
        {
          "packages/api/src/old.ts": `import { sendEmail } from "@asym/email"; export const sendOld = () => sendEmail("k");`,
        },
        [...ROWS, gone],
      ),
    ).toContain("RUN-003 is closed");
  });

  it("fails when something a row calls absent appears", () => {
    const rows: CensusRow[] = [
      ...ROWS,
      {
        id: "RUN-003",
        place: "The sign-in mail hook",
        anchors: [
          {
            file: "supabase/config.toml",
            symbol: "auth.hook.send_email",
            absent: true,
          },
        ],
        owner: "Identity",
        disposition: "reserved",
        closure: { state: "open", action: "Leave it off." },
      },
    ];

    expect(problems({ "supabase/config.toml": "[auth]\n" }, rows)).toBe("");

    expect(
      problems(
        { "supabase/config.toml": "[auth.hook.send_email]\nenabled = true\n" },
        rows,
      ),
    ).toContain("RUN-003 says");
  });
});

describe("the list itself", () => {
  it("refuses a doubled ID, a gap and a wrong order", () => {
    expect(problems({}, rowWith({ id: "RUN-001" }))).toContain(
      "RUN-001 is used twice",
    );

    expect(problems({}, rowWith({ id: "RUN-003" }))).toContain(
      "expected RUN-002",
    );

    expect(problems({}, ROWS.toReversed())).toContain("expected RUN-001");
  });

  it("refuses an unknown disposition, and one that belongs to keys", () => {
    const withDisposition = (disposition: string) =>
      closeMessageCensus({
        tree: treeOf(BASE),
        rows: ROWS.map((row) => ({ ...row, disposition })),
        classes: CLASSES,
        today: TODAY,
      }).problems.join("\n");

    expect(withDisposition("harmless")).toContain(
      '"harmless" is not a disposition',
    );

    expect(withDisposition("retired")).toContain(
      "belongs to keys and obligations",
    );
  });

  it("refuses a row with no owner, no action, no anchor or no commit", () => {
    expect(problems({}, rowWith({ owner: " " }))).toContain(
      "RUN-002 has no owner",
    );

    expect(
      problems({}, rowWith({ closure: { state: "open", action: "" } })),
    ).toContain("RUN-002 has no action");

    expect(problems({}, rowWith({ anchors: [] }))).toContain(
      "RUN-002 names no place",
    );

    expect(
      problems(
        {},
        rowWith({ closure: { state: "done", action: "Gone.", commit: "x" } }),
      ),
    ).toContain("RUN-002 is closed without the commit");
  });

  it("refuses a place that two rows name", () => {
    expect(
      problems({}, rowWith({ anchors: ROWS[0]?.anchors ?? [] })),
    ).toContain("RUN-001 and RUN-002 both name");
  });
});

describe("tests and examples", () => {
  const helper = {
    "tests/helpers/mail.ts": `import { sendEmail } from "@asym/email"; export const post = sendEmail;`,
  };

  it("lets a test call the mail code", () => {
    expect(problems(helper)).toBe("");
  });

  it("fails when production code imports a test helper", () => {
    const text = problems({
      ...helper,
      "packages/api/src/a.ts": `import { post } from "../../../tests/helpers/mail"; export const x = post;`,
    });

    expect(text).toContain("packages/api/src/a.ts");
    expect(text).toContain("`post`");
    expect(text).toContain("tests/helpers/mail.ts");
  });

  it("needs an owner, a review date, a trigger, and one of expiry or reason", () => {
    const [entry] = CLASSES;

    if (!entry) {
      throw new Error("No class to change");
    }

    const change = (part: Partial<NonproductionClass>) =>
      problems({}, ROWS, [{ ...entry, ...part }]);

    expect(change({ owner: "" })).toContain("has no owner");
    expect(change({ reviewedAt: "soon" })).toContain("has no review date");
    expect(change({ reviewTrigger: "" })).toContain("has no review trigger");
    expect(change({ expiresAt: "2027-01-01" })).toContain("exactly one of");
    expect(change({ reviewReason: undefined })).toContain("exactly one of");

    expect(
      change({ reviewReason: undefined, expiresAt: "2026-12-24" }),
    ).toContain("expired on 2026-12-24");

    expect(change({ reviewReason: undefined, expiresAt: "2026-12-25" })).toBe(
      "",
    );
  });
});

describe("the report", () => {
  it("has the same bytes for the same code in any order", async () => {
    const extra = {
      "packages/api/src/a.ts": `import { sendEmail } from "@asym/email"; export const a = () => sendEmail("k"); export const b = () => sendEmail("k");`,
    };

    const sources = { ...BASE, ...extra };

    const reportOf = async (order: string[]) =>
      await renderReport(
        closeMessageCensus({
          tree: treeOf(sources, order),
          rows: ROWS,
          classes: CLASSES,
          today: TODAY,
        }).report,
      );

    const files = Object.keys(sources);
    const first = await reportOf(files);

    await expect(reportOf(files)).resolves.toBe(first);
    await expect(reportOf(files.toReversed())).resolves.toBe(first);
  });
});

describe("this repository", () => {
  const tree = trackedTree();

  const closeWith = (
    rows: readonly CensusRow[],
    keep: (file: string) => boolean = () => true,
  ) =>
    closeMessageCensus({
      tree: { ...tree, files: tree.files.filter(keep) },
      rows,
      classes: NONPRODUCTION_CLASSES,
      today: TODAY,
    }).problems.join("\n");

  const without = (file: string) =>
    MESSAGE_CENSUS_ROWS.map((row) => ({
      ...row,
      anchors: row.anchors.filter((anchor) => anchor.file !== file),
    }));

  it("has a row for every place", () => {
    expect(closeWith(MESSAGE_CENSUS_ROWS)).toBe("");
  }, 60_000);

  it("turns red without the row of the CMS mail adapter", () => {
    expect(
      closeWith(without("apps/admin/src/cms/payload-runtime-integrations.ts")),
    ).toContain("`resolvePayloadEmailAdapter`");
  }, 60_000);

  it("turns red without the row of the sign-in mail", () => {
    expect(
      closeWith(without("packages/api/src/identity/auth-mail-store.ts")),
    ).toContain("packages/api/src/identity/auth-mail-store.ts");
  }, 60_000);

  it("turns red when the check skips the apps", () => {
    expect(
      closeWith(MESSAGE_CENSUS_ROWS, (file) => !file.startsWith("apps/")),
    ).toContain("apps/admin/src/cms/payload-runtime-integrations.ts");
  }, 60_000);

  it("keeps the July rows and records the CMS adapter as open work", () => {
    expect(MESSAGE_CENSUS_ROWS.slice(0, 23).map((row) => row.id)).toStrictEqual(
      Array.from(
        { length: 23 },
        (_, index) => `RUN-${String(index + 1).padStart(3, "0")}`,
      ),
    );

    const adapter = MESSAGE_CENSUS_ROWS.find((row) =>
      row.anchors.some(({ symbol }) => symbol === "resolvePayloadEmailAdapter"),
    );

    expect(adapter).toMatchObject({
      owner: "Web Studio",
      disposition: "remove_or_retire",
      closure: { state: "open" },
    });
  });
});
