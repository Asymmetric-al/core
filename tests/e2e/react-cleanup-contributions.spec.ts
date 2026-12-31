import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { AxeBuilder } from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import type { Locator, Page, Route, TestInfo } from "@playwright/test";
import { z } from "zod";

import { fullContributionDetail } from "../unit/apps/admin/app/contribution-detail-fixture";
import { makeDetailPayload } from "./fixtures/react-cleanup-detail-data";
import { compileTailwindCss } from "./helpers/compile-tailwind-css";
import { waitForOverlayOpen } from "./helpers/overlay";

const root = process.cwd();

const bundleState = {
  temporaryDirectory: "",
  javascript: "",
  css: "",
};

const actionPostSchema = z.object({
  sourceSurface: z.string(),
  expectedRevision: z.string(),
  payload: z.object({ amount: z.number() }),
  idempotencyKey: z.string(),
});

type ActionPost = z.infer<typeof actionPostSchema>;

const postedChangePatchSchema = z.looseObject({
  requestId: z.string(),
  decision: z.string(),
  confirmed: z.boolean(),
});

const postedChangeCommandSchema = z.looseObject({
  giftId: z.string(),
  action: z.string(),
  proposal: z.object({ amountCents: z.number() }),
  revision: z.number(),
  execute: z.boolean(),
  confirmed: z.boolean(),
});

const effectQuestionSchema = z.object({
  giftId: z.string(),
  revision: z.number(),
  proposal: z.object({ amountCents: z.number() }).optional(),
});

const REVIEWED_VERSION = "reviewed-version";

async function answerDonorEffect(route: Route) {
  const asked = effectQuestionSchema.parse(route.request().postDataJSON());
  const shown = { label: "General Fund", purposes: [], feeCoverCents: 0 };

  await route.fulfill({
    json: {
      giftId: asked.giftId,
      currency: "usd",
      revision: asked.revision,
      version: REVIEWED_VERSION,
      action: "amount_correction",
      amount: { from: 11_400, to: asked.proposal?.amountCents ?? 1200 },
      shown: { from: shown, to: shown },
      receipt: "replaced",
    },
  });
}

type Mode = {
  width: number;
  theme: "light" | "dark";
  motion: "reduce" | "no-preference";
  scenario: string;
};

async function runSuccessDialogChecks(
  page: Page,
  dialog: Locator,
  mode: Mode,
  tag: string,
  testInfo: TestInfo,
) {
  if (mode.scenario !== "success") {
    return;
  }

  await waitForOverlayOpen(dialog);

  const axe = await new AxeBuilder({ page })
    .include('[role="dialog"]')
    .analyze();

  expect(axe.violations).toEqual([]);
  await page.screenshot({
    path: testInfo.outputPath(`${tag}.png`),
    fullPage: true,
  });
}

async function verifyRefundOutcome(
  page: Page,
  dialog: Locator,
  amount: Locator,
  mode: Mode,
  posts: readonly ActionPost[],
  releaseReread: () => void,
) {
  if (mode.scenario === "failure") {
    const retry = dialog.getByRole("button", {
      name: "Retry",
      exact: true,
    });

    await expect(
      dialog.getByText("Refund may have been sent", { exact: true }),
    ).toBeVisible();
    await expect(retry).toBeDisabled();
    releaseReread();
    await expect(retry).toBeEnabled();
    await retry.click();
    await expect.poll(() => posts.length).toBe(2);
    expect(posts[1]).toEqual(posts[0]);
    await expect(
      dialog.getByText("Synthetic provider failure", { exact: true }),
    ).toBeVisible();
    await expect(amount).toHaveValue("50");
    await expect(
      dialog.getByRole("button", { name: "Retry", exact: true }),
    ).toBeEnabled();

    return;
  }

  if (mode.scenario === "stale") {
    await expect(
      dialog.getByRole("button", {
        name: "Reload latest gift",
        exact: true,
      }),
    ).toBeVisible();
    await expect(amount).toHaveValue("50");
    await expect(
      dialog.getByRole("button", { name: "Refund gift", exact: true }),
    ).toHaveCount(0);

    return;
  }

  await expect(dialog.getByTestId("operation-result-panel")).toBeVisible();
  await expect(
    dialog.getByText("Operation completed.", { exact: true }),
  ).toBeVisible();

  if (mode.scenario === "refresh-failure") {
    await expect(
      dialog
        .getByText(/refresh|reload/i)
        .filter({ hasText: /fail|could not|unavailable/i })
        .first(),
    ).toBeVisible();
  }

  await dialog
    .getByRole("button", {
      name: "Close operation result",
      exact: true,
    })
    .click();
  await expect(page.getByTestId("operation-result-panel")).toHaveCount(0);
}

async function closeRemainingDialog(page: Page) {
  if (await page.getByRole("dialog").count()) {
    await page.keyboard.press("Escape");
  }
}

test.beforeAll(async () => {
  bundleState.temporaryDirectory = mkdtempSync(
    path.join(tmpdir(), "core-react-cleanup-gifts-"),
  );
  execFileSync(
    "bun",
    [
      "--no-env-file",
      "tests/e2e/fixtures/build-react-cleanup.ts",
      bundleState.temporaryDirectory,
    ],
    { cwd: root, stdio: "pipe", timeout: 30_000 },
  );
  bundleState.javascript = readFileSync(
    path.join(bundleState.temporaryDirectory, "react-cleanup-contributions.js"),
    "utf-8",
  );
  const stylesheet = path.join(root, "packages/ui/styles/globals.css");
  bundleState.css = await compileTailwindCss(stylesheet, {
    base: root,
    optimize: false,
  });
});

test.afterAll(() => {
  if (bundleState.temporaryDirectory) {
    rmSync(bundleState.temporaryDirectory, { recursive: true, force: true });
  }
});

const id = "00000000-0000-4000-8000-0000000000aa";

const modes: Mode[] = [
  ...[320, 1280].flatMap((width) =>
    (["light", "dark"] as const).flatMap((theme) =>
      (["reduce", "no-preference"] as const).map((motion) => ({
        width,
        theme,
        motion,
        scenario: "success",
      })),
    ),
  ),
  ...["failure", "stale", "refresh-failure"].map((scenario) => ({
    width: 320,
    theme: "dark" as const,
    motion: "reduce" as const,
    scenario,
  })),
];

for (const surface of ["Hub", "CRM"]) {
  for (const mode of modes) {
    const tag = `${surface}-${mode.width}-${mode.theme}-${mode.motion}-${mode.scenario}`;

    test(`synthetic gift operations preserve financial and focus behavior: ${tag}`, async ({
      page,
    }, testInfo) => {
      await page.setViewportSize({ width: mode.width, height: 900 });
      await page.emulateMedia({
        colorScheme: mode.theme,
        reducedMotion: mode.motion,
      });

      const errors: string[] = [];
      const blocked: string[] = [];
      const posts: ActionPost[] = [];

      let actionSent = false;

      const rereadAfterFailure: PromiseWithResolvers<void> =
        Promise.withResolvers();

      page.on("pageerror", (error) => errors.push(error.message));
      const detailAnswer = makeDetailPayload(id, "Synthetic Donor");

      const detail: typeof detailAnswer.contribution = {
        ...detailAnswer.contribution,
        stagedGift: {
          id: "staged-1",
          status: "posted",
          receiptStatus: "pending",
          crmPostStatus: "posted",
          reviewReason: null,
          twentyRecordId: null,
        },
        actionAvailability: [
          {
            actionType: "refund",
            available: true,
            blockedReason: null,
            nextStep: null,
            riskLevel: "high",
          },
          {
            actionType: "amount_correction",
            available: true,
            blockedReason: null,
            nextStep: null,
            riskLevel: "high",
          },
        ],
      };

      await page.route("**/*", async (route) => {
        const request = route.request();
        const url = new URL(request.url());

        if (url.hostname !== "localhost") {
          blocked.push(request.url());
          await route.abort();

          return;
        }

        if (url.pathname.endsWith("/actions")) {
          const body = actionPostSchema.parse(request.postDataJSON());
          posts.push(body);
          actionSent = true;

          if (mode.scenario === "failure") {
            await route.fulfill({
              status: posts.length === 1 ? 500 : 422,
              json: {
                error: "Synthetic provider failure",
                requestId: "req-action-fixture",
              },
            });

            return;
          }

          if (mode.scenario === "stale") {
            detail.revision = "2026-05-26T00:00:00.000Z#1";
            await route.fulfill({
              status: 409,
              json: { error: "Gift changed during editing" },
            });

            return;
          }

          await route.fulfill({
            json: {
              requestId: "req-action-fixture",
              result: {
                auditEventId: "audit-fixture",
                adjustmentId: "adjustment-fixture",
                approvalStatus: "applied",
                taskIds: [],
                canonicalContribution: {},
                providerOutcome: {
                  status: "succeeded",
                  provider: "stripe",
                  referenceId: "re-fixture",
                },
              },
            },
          });

          return;
        }

        if (url.pathname.startsWith("/api/admin/contribution-operations/")) {
          if (actionSent && mode.scenario === "failure") {
            await rereadAfterFailure.promise;
          }

          if (actionSent && mode.scenario === "refresh-failure") {
            await route.fulfill({
              status: 503,
              json: { error: "Synthetic refresh failure" },
            });

            return;
          }

          await route.fulfill({
            json: { ...detailAnswer, contribution: detail },
          });

          return;
        }

        if (url.pathname === "/react-cleanup-fixture") {
          await route.fulfill({
            contentType: "text/html",
            body: `<!doctype html><html lang="en" class="${mode.theme === "dark" ? "dark" : ""}"><head><meta name="viewport" content="width=device-width,initial-scale=1"><title>Core cleanup verification</title></head><body><div id="root"></div></body></html>`,
          });

          return;
        }

        blocked.push(request.url());
        await route.abort();
      });

      try {
        await page.goto("http://localhost:48329/react-cleanup-fixture");
        await page.addStyleTag({ content: bundleState.css });
        await page.addScriptTag({ content: bundleState.javascript });

        const opener = page.getByRole("button", {
          name: `Open ${surface} gift`,
          exact: true,
        });

        await expect(opener).toBeVisible();
        await opener.focus();
        await page.keyboard.press("Enter");
        const sheet = page.getByRole("dialog").first();
        await waitForOverlayOpen(sheet);
        await expect(
          sheet.getByText("Synthetic Donor", { exact: true }).first(),
        ).toBeVisible();
        const refund = sheet.getByRole("button", { name: /refund gift/i });
        await expect(refund).toBeEnabled();
        await refund.focus();
        await page.keyboard.press("Enter");
        const dialog = page.getByRole("dialog").last();
        const amount = dialog.getByLabel("Amount (USD)", { exact: true });
        await expect(amount).toHaveValue("200.00");
        await amount.fill("200.01");
        await expect(
          dialog.getByRole("button", { name: "Refund gift", exact: true }),
        ).toBeDisabled();
        expect(posts).toHaveLength(0);
        await amount.fill("50");
        await dialog
          .getByLabel("Reason", { exact: true })
          .fill("Synthetic verification refund");
        await dialog.getByRole("checkbox").check();

        await runSuccessDialogChecks(page, dialog, mode, tag, testInfo);

        await dialog
          .getByRole("button", { name: "Refund gift", exact: true })
          .click();
        await expect.poll(() => posts.length).toBe(1);
        const post = actionPostSchema.parse(posts[0]);

        expect(post.sourceSurface).toBe(
          surface === "Hub" ? "contribution_hub" : "donor_crm_record",
        );
        expect(post.expectedRevision).toBe("2026-05-26T00:00:00.000Z#0");
        expect(post.payload.amount).toBe(5000);
        expect(post.idempotencyKey).toEqual(expect.any(String));

        await verifyRefundOutcome(
          page,
          dialog,
          amount,
          mode,
          posts,
          rereadAfterFailure.resolve,
        );

        await page.keyboard.press("Escape");
        await closeRemainingDialog(page);

        await expect(opener).toBeFocused();
        expect(errors).toEqual([]);
        expect(blocked).toEqual([]);

        const overflow = await page.evaluate(
          () => document.documentElement.scrollWidth > innerWidth,
        );

        expect(overflow).toBe(false);
      } finally {
        rereadAfterFailure.resolve();
        await testInfo.attach("synthetic-operation-evidence", {
          body: JSON.stringify({ tag, posts, errors, blocked }, null, 2),
          contentType: "application/json",
        });
      }
    });
  }
}

test("posted approval shows the stored decision even when another approver won", async ({
  page,
}) => {
  const requestId = "10000000-0000-4000-8000-000000000099";
  let status = "pending";
  const patchPayloads: z.infer<typeof postedChangePatchSchema>[] = [];

  await page.route("**/*", async (route) => {
    const pathname = new URL(route.request().url()).pathname;

    if (pathname === "/react-cleanup-fixture") {
      await route.fulfill({
        contentType: "text/html",
        body: '<!doctype html><html lang="en"><title>Gift review</title><div id="root"></div></html>',
      });

      return;
    }

    if (
      pathname === "/api/admin/contribution-operations/posted-changes/preview"
    ) {
      await answerDonorEffect(route);

      return;
    }

    if (pathname === "/api/admin/contribution-operations/posted-changes") {
      if (route.request().method() === "PATCH") {
        patchPayloads.push(
          postedChangePatchSchema.parse(route.request().postDataJSON()),
        );
        status = "refused";
        await route.fulfill({ json: { id: requestId, status } });

        return;
      }

      await route.fulfill({
        json: {
          giftId: id,
          currency: "USD",
          imported: false,
          revision: 0,
          funds: [],
          canRequest: false,
          canRefund: false,
          requests: [
            {
              id: requestId,
              status,
              action: "amount_correction",
              proposal: { amountCents: 1200 },
              reason: "Review amount",
              decisionReason: null,
              canDecide: status === "pending",
            },
          ],
        },
      });

      return;
    }

    if (pathname.startsWith("/api/admin/contribution-operations/")) {
      await route.fulfill({
        json: {
          requestId: "req-posted-detail",
          contribution: {
            ...fullContributionDetail(id),
            isPostedLineBasedGift: true,
            canReviewPostedChanges: true,
          },
        },
      });

      return;
    }

    await route.abort();
  });
  await page.goto("http://localhost:48329/react-cleanup-fixture");
  await page.addStyleTag({ content: bundleState.css });
  await page.addScriptTag({ content: bundleState.javascript });
  await page.getByRole("button", { name: "Open Hub gift" }).click();
  const section = page.getByRole("region", { name: "Posted gift requests" });
  await expect(section.getByText("Awaiting a decision.")).toBeVisible();
  await expect(
    section.getByText("This gift shows $12.00 instead of $114.00."),
  ).toBeVisible();
  await section.getByLabel("Decision reason").fill("Checked this request");
  await section
    .getByRole("checkbox", { name: "Confirm this decision" })
    .check();
  await section.getByRole("button", { name: "Approve request" }).focus();
  await page.keyboard.press("Enter");
  await expect(
    section.getByText("Request refused. Gift unchanged."),
  ).toBeVisible();
  expect(patchPayloads).toEqual([
    expect.objectContaining({
      requestId,
      decision: "approve",
      confirmed: true,
    }),
  ]);
});

test("a posted gift says what the donor received once, before and after an answer is saved", async ({
  page,
}) => {
  let answered = false;

  await page.route("**/*", async (route) => {
    const { pathname } = new URL(route.request().url());

    if (pathname === "/react-cleanup-fixture") {
      await route.fulfill({
        contentType: "text/html",
        body: '<!doctype html><html lang="en"><title>Gift review</title><div id="root"></div></html>',
      });

      return;
    }

    if (pathname === "/api/admin/contribution-operations/posted-changes") {
      await route.fulfill({
        json: {
          giftId: id,
          currency: "usd",
          imported: false,
          funds: [],
          canRequest: false,
          canRefund: false,
          requests: [],
        },
      });

      return;
    }

    if (pathname === "/api/admin/contributions/deductibility") {
      answered = true;
      await route.fulfill({
        json: { answer: { deductibility_policy: "non_deductible" } },
      });

      return;
    }

    if (pathname === `/api/admin/contributions/${id}/deductibility`) {
      await route.fulfill({
        json: {
          receipt: null,
          currency: "usd",
          deductible_total: answered ? 0 : 11_400,
          is_confirmed: answered,
          lines: [
            {
              line_id: "10000000-0000-4000-8000-000000000001",
              line_number: 1,
              amount: 11_400,
              is_fee_cover: false,
              designation_name: "General Fund",
              override: null,
              facts: {
                line_id: "10000000-0000-4000-8000-000000000001",
                deductibility_policy: answered
                  ? "non_deductible"
                  : "fully_deductible",
                deductible_amount: answered ? 0 : 11_400,
                goods_services_fmv: null,
                quid_pro_quo: null,
                in_kind_description: null,
                is_deductible: !answered,
                source: answered ? "line" : "built_in",
                is_confirmed: answered,
              },
            },
          ],
        },
      });

      return;
    }

    if (pathname.startsWith("/api/admin/contribution-operations/")) {
      const detail = fullContributionDetail(id);

      await route.fulfill({
        json: {
          requestId: "req-posted-detail",
          contribution: {
            ...detail,
            amount: { ...detail.amount, taxDeductible: answered ? 0 : 11_400 },
            revision: `2026-05-26T00:00:00.000Z#${answered ? 1 : 0}`,
            isPostedLineBasedGift: true,
            canReviewPostedChanges: true,
            canSetDeductibility: true,
          },
        },
      });

      return;
    }

    await route.abort();
  });
  await page.goto("http://localhost:48329/react-cleanup-fixture");
  await page.addStyleTag({ content: bundleState.css });
  await page.addScriptTag({ content: bundleState.javascript });
  await page.getByRole("button", { name: "Open Hub gift" }).click();

  const received = page.getByRole("region", {
    name: "What the donor received",
  });

  const unanswered = page.getByText("Nobody has said what the donor received.");

  await expect(unanswered).toHaveCount(1);
  await expect(received).toHaveCount(1);
  await received.getByRole("button", { name: "Change: General Fund" }).click();

  const dialog = page.getByRole("dialog").last();
  await dialog.getByRole("radio", { name: /^Not deductible/ }).check();
  await dialog.getByLabel(/^Reason/).fill("Event ticket");
  await dialog.getByRole("button", { name: "Save" }).click();

  await expect(page.getByText(/Deductible: \$0\.00/)).toHaveCount(1);
  await expect(unanswered).toHaveCount(0);
  await expect(received).toHaveCount(1);
});

for (const width of [320, 390]) {
  test(`long giver and fund names stay inside the gift sheet at ${width}px`, async ({
    page,
  }) => {
    const giver = "Konstantinopolitanische Gemeinschaft Oberammergau Partners";
    const fund = "Wasserversorgungsinfrastruktur Mountain Villages Fund 2027";
    const email = `${"giver.with.a.long.address".repeat(2)}@example.invalid`;

    await page.setViewportSize({ width, height: 844 });
    await page.route("**/*", async (route) => {
      const { pathname } = new URL(route.request().url());

      if (pathname === "/react-cleanup-fixture") {
        await route.fulfill({
          contentType: "text/html",
          body: '<!doctype html><html lang="en"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Gift review</title><div id="root"></div></html>',
        });

        return;
      }

      if (pathname === "/api/admin/contribution-operations/posted-changes") {
        await route.fulfill({
          json: {
            giftId: id,
            currency: "usd",
            imported: false,
            funds: [{ id: "fund-1", name: fund }],
            canRequest: true,
            canRefund: false,
            directActions: ["amount_correction"],
            revision: 2,
            lines: [],
            requests: [],
          },
        });

        return;
      }

      if (pathname.startsWith("/api/admin/contribution-operations/")) {
        const detail = fullContributionDetail(id);

        await route.fulfill({
          json: {
            requestId: "req-long-names",
            contribution: {
              ...detail,
              shared: {
                ...detail.shared,
                donorName: giver,
                designationSummary: {
                  ...detail.shared.designationSummary,
                  fundName: fund,
                },
              },
              donor: detail.donor && { ...detail.donor, name: giver, email },
              designations: {
                ...detail.designations,
                lines: detail.designations.lines.map((line) => ({
                  ...line,
                  fundName: fund,
                })),
              },
              isPostedLineBasedGift: true,
              canReviewPostedChanges: true,
            },
          },
        });

        return;
      }

      await route.abort();
    });
    await page.goto("http://localhost:48329/react-cleanup-fixture");
    await page.addStyleTag({ content: bundleState.css });
    await page.addScriptTag({ content: bundleState.javascript });
    await page.getByRole("button", { name: "Open Hub gift" }).click();

    const sheet = page.getByRole("dialog").first();
    await expect(sheet.getByRole("heading", { name: giver })).toBeVisible();
    await expect(
      sheet.getByRole("region", { name: "Posted gift requests" }),
    ).toBeVisible();

    const hidden = await sheet
      .locator('[data-slot="scroll-area-viewport"]')
      .first()
      .evaluate((viewport) => viewport.scrollWidth - viewport.clientWidth);

    expect(hidden).toBeLessThanOrEqual(0);

    for (const text of [giver, email, fund]) {
      const shown = sheet.getByText(text, { exact: true }).first();

      expect(
        await shown.evaluate((node) => node.scrollWidth - node.clientWidth),
        text,
      ).toBeLessThanOrEqual(0);
    }
  });
}

const READING_VIEWS = [
  { name: "wide", width: 1280, text: "100%" },
  { name: "320px", width: 320, text: "100%" },
  { name: "320px-text-200", width: 320, text: "200%" },
  { name: "text-200", width: 640, text: "200%" },
];

const readingModes = (["light", "dark"] as const).flatMap((theme) =>
  READING_VIEWS.map((view) => ({ ...view, theme })),
);

async function setReadingMode(
  page: Page,
  { theme, text }: (typeof readingModes)[number],
) {
  await page.evaluate(
    ({ dark, size }) => {
      document.documentElement.classList.toggle("dark", dark);
      document.documentElement.style.fontSize = size;
    },
    { dark: theme === "dark", size: text },
  );
}

async function expectNothingCut(notice: Locator) {
  await expect(notice).toBeVisible();

  const cut = await notice.evaluate((node) =>
    [node, ...node.querySelectorAll("*")].flatMap((part) =>
      part.clientWidth > 0 &&
      (part.scrollWidth > part.clientWidth + 1 ||
        part.scrollHeight > part.clientHeight + 1)
        ? [part.textContent]
        : [],
    ),
  );

  expect(cut).toEqual([]);
}

async function openPostedAmount(
  page: Page,
  mode: (typeof readingModes)[number],
  access: "direct" | "request" | "decide",
) {
  const requestOnly = access !== "direct";
  const { width, theme } = mode;
  await page.setViewportSize({ width, height: 844 });
  await page.emulateMedia({ colorScheme: theme });
  const commands: z.infer<typeof postedChangeCommandSchema>[] = [];

  await page.route("**/*", async (route) => {
    const pathname = new URL(route.request().url()).pathname;

    if (pathname === "/react-cleanup-fixture") {
      await route.fulfill({
        contentType: "text/html",
        body: '<!doctype html><html lang="en"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Gift review</title><div id="root"></div></html>',
      });

      return;
    }

    if (
      pathname === "/api/admin/contribution-operations/posted-changes/preview"
    ) {
      await answerDonorEffect(route);

      return;
    }

    if (pathname === "/api/admin/contribution-operations/posted-changes") {
      if (route.request().method() === "POST") {
        commands.push(
          postedChangeCommandSchema.parse(route.request().postDataJSON()),
        );
        await route.fulfill({ json: { id, status: "applied" } });

        return;
      }

      await route.fulfill({
        json: {
          giftId: id,
          currency: "usd",
          onlinePayment: {
            currency: "usd",
            paidCents: 15_000,
            refundedCents: requestOnly ? null : 3600,
            lostCents: requestOnly ? null : 0,
            maximumCents: 11_400,
          },
          imported: false,
          funds: [],
          canRequest: true,
          canRefund: false,
          directActions: requestOnly ? [] : ["amount_correction"],
          revision: 2,
          lines: [],
          requests:
            access === "decide"
              ? [
                  {
                    id: "8f0d6c1e-6a0b-4c1d-9a53-2f7f0c2b7e11",
                    status: "pending",
                    action: "amount_correction",
                    proposal: { amountCents: 11_400 },
                    reason: "Bank statement",
                    decisionReason: null,
                    canDecide: true,
                  },
                ]
              : [],
        },
      });

      return;
    }

    if (pathname.startsWith("/api/admin/contribution-operations/")) {
      await route.fulfill({
        json: {
          requestId: "req-posted-detail",
          contribution: {
            ...fullContributionDetail(id),
            isPostedLineBasedGift: true,
            canReviewPostedChanges: true,
          },
        },
      });

      return;
    }

    await route.abort();
  });
  await page.goto("http://localhost:48329/react-cleanup-fixture");
  await page.addStyleTag({ content: bundleState.css });
  await page.addScriptTag({ content: bundleState.javascript });
  await setReadingMode(page, mode);
  await page.getByRole("button", { name: "Open Hub gift" }).click();
  const panel = page.getByRole("region", { name: "Posted gift requests" });
  const amount = panel.getByLabel("Amount (USD)");

  const ready =
    access === "decide"
      ? panel.getByRole("button", { name: "Approve request" })
      : amount;

  await expect(ready).toBeVisible();
  await waitForOverlayOpen(page.getByRole("dialog").last());

  return { commands, panel, amount };
}

async function expectGiftSheetFits(page: Page) {
  const sheet = page.getByRole("dialog").last();
  const viewport = sheet.locator('[data-slot="scroll-area-viewport"]').first();

  for (const area of [sheet, viewport]) {
    expect(
      await area.evaluate((node) => node.scrollWidth - node.clientWidth),
    ).toBeLessThanOrEqual(1);
  }
}

for (const theme of ["light", "dark"] as const) {
  test(`a requester can read the payment limit without sideways scrolling at 200% (${theme})`, async ({
    page,
  }) => {
    const { commands, panel, amount } = await openPostedAmount(
      page,
      { width: 320, text: "200%", theme, name: "320px-text-200" },
      "request",
    );

    const notice =
      "The donor paid $150.00 online. The amount can be corrected up to $114.00.";

    const refusal =
      "This gift was paid online. The amount can't be higher than $114.00.";

    await expectNothingCut(panel.getByText(notice, { exact: true }));
    await expectGiftSheetFits(page);
    await amount.fill("114.01");
    await expect(amount).toHaveAttribute("aria-invalid", "true");
    await expectNothingCut(panel.getByText(refusal, { exact: true }));
    await expectGiftSheetFits(page);
    await expect(panel).not.toContainText(
      /lost in a dispute|and got \$|\$36\.00/,
    );
    await expect(
      panel.getByRole("button", { name: "Apply correction" }),
    ).toHaveCount(0);
    await expectNothingCut(
      panel.getByRole("button", { name: "Submit for approval" }),
    );
    await amount.fill("114.00");
    await expect(amount).toHaveAttribute("aria-invalid", "false");
    await expect(panel.getByRole("note")).toContainText(
      "What the donor will see",
    );
    await expectGiftSheetFits(page);
    expect(commands).toEqual([]);
  });
}

for (const theme of ["light", "dark"] as const) {
  test(`an approver can read and press both decisions at 200% (${theme})`, async ({
    page,
  }) => {
    const { panel } = await openPostedAmount(
      page,
      { width: 320, text: "200%", theme, name: "320px-text-200" },
      "decide",
    );

    const approve = panel.getByRole("button", { name: "Approve request" });
    const refuse = panel.getByRole("button", { name: "Refuse request" });

    await expect(panel.getByRole("note")).toContainText(
      "What the donor will see if you approve",
    );
    await expectNothingCut(approve);
    await expectNothingCut(refuse);
    await expectGiftSheetFits(page);
    await panel.getByLabel("Decision reason").fill("Matches the statement");
    await panel
      .getByRole("checkbox", { name: "Confirm this decision" })
      .click();
    await expect(approve).toBeEnabled();
    await expect(refuse).toBeEnabled();
  });
}

for (const mode of readingModes) {
  const { theme, name } = mode;

  test(`applies the reviewed posted amount after showing what the donor will see (${theme}, ${name})`, async ({
    page,
  }, testInfo) => {
    const { commands, panel, amount } = await openPostedAmount(
      page,
      mode,
      "direct",
    );

    await expect(amount).toHaveAccessibleDescription(
      /The donor paid \$150\.00 online and got \$36\.00 back\./,
    );
    await amount.fill("114.01");
    await expect(amount).toHaveAttribute("aria-invalid", "true");
    await expect(
      panel.getByText(
        "This gift was paid online. The donor paid $150.00 and got $36.00 back, so the amount can't be higher than $114.00.",
      ),
    ).toBeVisible();
    expect(commands).toEqual([]);
    await amount.fill("12.50");
    await expect(panel.getByText("Change amount: $12.50")).toBeVisible();

    const confirm = panel.getByRole("checkbox", {
      name: "Confirm this correction",
    });

    const consequence = panel.getByRole("note");

    await expect(consequence).toContainText("What the donor will see");
    await expect(consequence).toContainText(
      "This gift shows $12.50 instead of $114.00.",
    );
    await expect(consequence).toContainText(
      "A new receipt replaces the donor’s current one.",
    );
    await expect(consequence).toContainText(
      "You opened this gift from Contributions.",
    );
    await expect(confirm).toBeEnabled();
    await expectNothingCut(consequence);
    await expectGiftSheetFits(page);

    const axe = await new AxeBuilder({ page })
      .include('[role="dialog"]')
      .analyze();

    expect(axe.violations).toEqual([]);
    await consequence.scrollIntoViewIfNeeded();
    await page.screenshot({
      path: testInfo.outputPath(`donor-consequence-${theme}-${name}.png`),
    });
    await panel
      .getByLabel("Reason", { exact: true })
      .fill("Reviewed posted gift");
    await confirm.check();
    await panel.getByRole("button", { name: "Apply correction" }).click();
    await expect(panel.getByRole("status")).toHaveText("Correction applied.");
    expect(commands).toEqual([
      expect.objectContaining({
        giftId: id,
        action: "amount_correction",
        proposal: { amountCents: 1250 },
        revision: 2,
        execute: true,
        confirmed: true,
        reviewedVersion: REVIEWED_VERSION,
      }),
    ]);
  });
}

for (const mode of readingModes) {
  const { theme, width, name } = mode;

  test(`says what the chosen donor will see before a gift is linked (${theme}, ${name})`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize({ width, height: 844 });
    await page.emulateMedia({ colorScheme: theme });

    await page.route("**/*", async (route) => {
      const { pathname } = new URL(route.request().url());

      if (pathname === "/react-cleanup-fixture") {
        await route.fulfill({
          contentType: "text/html",
          body: '<!doctype html><html lang="en"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Gift review</title><div id="root"></div></html>',
        });

        return;
      }

      if (pathname === "/api/admin/crm/records") {
        await route.fulfill({
          json: {
            rows: [
              {
                id: "donor-7",
                recordType: "individual",
                displayName: "Ruth Ames",
                primaryContactLine: "ruth@example.invalid",
                lifecycleStatus: "active",
              },
            ],
            nextCursor: null,
            hasMore: false,
          },
        });

        return;
      }

      if (pathname.startsWith("/api/admin/contribution-operations/")) {
        const detail = fullContributionDetail(id);

        await route.fulfill({
          json: {
            requestId: "req-link-donor",
            contribution: {
              ...detail,
              shared: {
                ...detail.shared,
                donorId: null,
                donorName: "Anonymous donor",
                receiptStatus: "pending",
              },
              donor: null,
              stagedGift: {
                id: "10000000-0000-4000-8000-0000000005a1",
                status: "needs_review",
                receiptStatus: "pending",
                crmPostStatus: null,
                reviewReason: null,
                twentyRecordId: null,
                updatedAt: "2026-05-26T00:00:00.000Z",
                holds: [],
              },
              actionAvailability: [
                {
                  actionType: "donor_relink",
                  available: true,
                  blockedReason: null,
                  nextStep: null,
                  riskLevel: "high",
                },
              ],
            },
          },
        });

        return;
      }

      await route.abort();
    });
    await page.goto("http://localhost:48329/react-cleanup-fixture");
    await page.addStyleTag({ content: bundleState.css });
    await page.addScriptTag({ content: bundleState.javascript });
    await setReadingMode(page, mode);
    await page.getByRole("button", { name: "Open Hub gift" }).click();
    await page.getByRole("button", { name: "Link donor" }).click();

    const dialog = page.getByRole("dialog").last();
    const confirm = dialog.getByRole("checkbox");
    await expect(confirm).toBeDisabled();
    await dialog.getByLabel("Find the donor").fill("Ruth");
    await dialog.getByRole("button", { name: "Search" }).click();
    await dialog.getByRole("radio", { name: /Ruth Ames/ }).click();

    const notice = dialog
      .getByRole("note")
      .filter({ hasText: "What the donor will see" });

    await expect(notice).toContainText(
      "This gift then shows in Ruth Ames’s giving history.",
    );
    await expect(notice).toContainText("Linking sends no receipt.");
    await expect(notice).toContainText(
      "You opened this gift from Contributions.",
    );
    await expect(confirm).toBeEnabled();
    await expectNothingCut(notice);

    const axe = await new AxeBuilder({ page })
      .include('[role="dialog"]')
      .analyze();

    expect(axe.violations).toEqual([]);
    await notice.scrollIntoViewIfNeeded();
    await page.screenshot({
      path: testInfo.outputPath(`link-donor-${theme}-${name}.png`),
    });
  });
}
