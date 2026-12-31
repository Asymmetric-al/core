import { AxeBuilder } from "@axe-core/playwright";
import { z } from "zod";

import {
  AGENT_RECORD,
  CONVERSATION,
  CONVERSATION_RECORD,
} from "./support-composer-records";
import { expect, test } from "./test";

import type { Page, Route } from "@playwright/test";

test.use({
  fixture: {
    path: "/support-composer.html?reply=email",
    heading: "Support composer",
  },
});

const BASE = "/api/admin/support";
const DIGEST = "a".repeat(64);

const DESTINATION = {
  messageId: "message-1",
  messagesSeen: 1,
  to: "office@example.test",
  from: "grace@example.test",
  others: 1,
  subject: "Re: Receipt for my March gift",
  senderEmail: "care@mission.test",
  senderName: "Mission Care",
  fingerprint: "f".repeat(64),
};

const DESK = {
  enabled: true,
  target: { ...DESTINATION, problem: null },
  draft: null,
};

const READS = new Map<string, object>([
  [`${BASE}/agents`, { agents: [AGENT_RECORD] }],
  [`${BASE}/canned-responses`, { cannedResponses: [] }],
  [
    `${BASE}/conversations/${CONVERSATION}`,
    { conversation: CONVERSATION_RECORD },
  ],
  [`${BASE}/conversations/${CONVERSATION}/email-reply`, DESK],
  [`${BASE}/conversations/${CONVERSATION}/messages`, { messages: [] }],
]);

const savedDraft = z.object({
  draftId: z.string(),
  revision: z.int(),
  fingerprint: z.literal(DESTINATION.fingerprint),
});

const FINISHED =
  '<div style="font-family:sans-serif"><p>Dear Grace Park,</p><p>Your receipt is attached to your giving page.</p><p>Avery Admin<br>Donor care</p></div>';

class ReplyApi {
  readonly calls: string[] = [];
  readonly unexpected: string[] = [];
  private release: () => void = () => {};
  private held = Promise.resolve();

  hold() {
    this.held = new Promise((resolve) => {
      this.release = resolve;
    });
  }

  letGo() {
    this.release();
  }

  async install(page: Page) {
    await page.route("**/api/admin/support/**", (route) => this.answer(route));
  }

  private async answer(route: Route) {
    const request = route.request();
    const method = request.method();
    const path = new URL(request.url()).pathname;
    const isReply = path.endsWith("/conversation-composer/email-reply");

    if (isReply && method === "PATCH") {
      const { draftId, revision } = savedDraft.parse(request.postDataJSON());

      this.calls.push("save");

      await route.fulfill({
        json: {
          draft: {
            id: draftId,
            revision: revision + 1,
            updatedAt: "2026-11-10T15:05:00.000Z",
          },
          review: {
            ready: true,
            digest: DIGEST,
            target: DESTINATION,
            html: FINISHED,
            hasFields: true,
            changed: false,
          },
        },
      });

      return;
    }

    if (isReply && method === "POST") {
      this.calls.push("send");
      await this.held;

      await route.fulfill({
        status: 201,
        json: { message: { id: "sent-1", conversationId: CONVERSATION } },
      });

      return;
    }

    const read = method === "GET" ? READS.get(path) : undefined;

    if (read) {
      await route.fulfill({ json: read });

      return;
    }

    this.unexpected.push(`${method} ${path}`);
    await route.fulfill({ status: 404, json: { error: "Not in fixture." } });
  }
}

const violations = async (page: Page) => {
  const { violations: found } = await new AxeBuilder({ page })
    .include("main")
    .analyze();

  return found.map(({ id, nodes }) => ({
    id,
    nodes: nodes.map(({ html }) => html),
  }));
};

const fitsAcross = (page: Page) =>
  page.evaluate(
    () =>
      document.documentElement.scrollWidth <=
      document.documentElement.clientWidth,
  );

test("a reply by email names its address, shows its filled-in words before it leaves, and gives the keyboard back to the editor", async ({
  page,
  runtimeErrors,
}, testInfo) => {
  const api = new ReplyApi();
  await api.install(page);

  const composer = page.getByRole("group", { name: "Conversation composer" });
  const editor = composer.getByRole("textbox", { name: "Reply message" });
  const send = composer.getByRole("button", { name: /^Send(ing)? reply$/ });

  await expect(editor).toBeFocused();
  await expect(composer).toContainText("office@example.test");
  await expect(composer).toContainText(
    "This person wrote from grace@example.test and asks for answers at office@example.test.",
  );
  await expect(composer).toContainText("One other person was on this message.");
  await expect(send).toBeDisabled();
  await expect(composer.getByRole("button", { name: /attach/i })).toHaveCount(
    0,
  );

  await page.keyboard.type("Dear {{donor.name}}, your receipt is ready.");
  expect(await fitsAcross(page)).toBe(true);
  expect(await violations(page)).toEqual([]);
  await page.screenshot({ path: testInfo.outputPath("reply.png") });

  await page.keyboard.press("Control+Enter");
  const dialog = page.getByRole("dialog", { name: "Check your reply" });
  await expect(dialog).toBeVisible();
  await expect(
    dialog.getByRole("heading", { name: "Check your reply" }),
  ).toBeFocused();
  await expect(dialog).toContainText("office@example.test");
  await expect(dialog).toContainText("Mission Care <care@mission.test>");
  await expect(
    dialog.frameLocator("iframe").getByText("Dear Grace Park,"),
  ).toBeVisible();
  expect(api.calls).toEqual(["save"]);
  expect(await fitsAcross(page)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath("check.png") });

  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(editor).toBeFocused();
  expect(api.calls).toEqual(["save"]);

  await page.keyboard.press("Control+Enter");
  await expect(dialog).toBeVisible();
  api.hold();

  const confirm = dialog.getByRole("button", { name: /^Send(ing|)( reply)?$/ });
  await confirm.focus();
  await page.keyboard.press("Enter");
  await expect(confirm).toHaveAttribute("aria-busy", "true");
  await expect(confirm).toBeFocused();
  await page.keyboard.press("Enter");
  await page.keyboard.press("Escape");
  await expect(dialog).toBeVisible();
  api.letGo();

  await expect(dialog).toBeHidden();
  await expect(editor).toHaveText("");
  await expect(editor).toBeFocused();
  await expect(
    page.getByText(
      "Reply queued. Its delivery status is shown in the conversation.",
    ),
  ).toBeVisible();
  expect(api.calls).toEqual(["save", "send"]);
  expect(api.unexpected).toEqual([]);

  await page.goto("about:blank");
  expect(runtimeErrors.length).toBeGreaterThan(0);
  expect(
    runtimeErrors.filter(
      (message) =>
        !/^Blocked script execution in 'about:(blank|srcdoc)'/.test(message),
    ),
  ).toEqual([]);
  runtimeErrors.length = 0;
});
