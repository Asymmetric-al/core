import { createHmac, randomUUID } from "node:crypto";

import { expect } from "@playwright/test";
import type {
  APIResponse,
  Browser,
  BrowserContext,
  Page,
} from "@playwright/test";

import { sessionAccessToken } from "../auth-mail";
import { STRIPE_JS_STUB, stubStripeAtTheNetwork } from "../guest-giving";
import { documentScopeHeaders, signIn } from "../request-scope-reads";
import type { Person } from "../request-scope-reads";
import { proveStaffPassword } from "../staff-proof";
import type { Providers } from "./providers";
import { ONE_GIFT_PORTS, requiredSetting } from "./settings";
import { dataApi } from "./world";
import type { JsonObject, OneGiftWorld } from "./world";

export const surface = {
  website: (host: string) => `http://${host}:${ONE_GIFT_PORTS.donor}`,
  portal: `http://localhost:${ONE_GIFT_PORTS.donor}`,
  missionControl: `http://localhost:${ONE_GIFT_PORTS.admin}`,
  workspace: `http://localhost:${ONE_GIFT_PORTS.missionary}`,
};

const CARD_FIELD = `${STRIPE_JS_STUB}
(() => {
  const make = window.Stripe;
  window.Stripe = Object.assign((...args) => {
    const stripe = make(...args);
    const confirm = stripe.confirmPayment.bind(stripe);
    stripe.confirmPayment = async (options) => {
      const answer = await confirm(options);
      return answer.paymentIntent
        ? { paymentIntent: await window.oneGiftCharge(options.clientSecret) }
        : answer;
    };
    return stripe;
  }, { version: make.version });
})();`;

const CHALLENGE_FIELD = `(() => {
  const widgets = new Map();
  const issue = async (id) => {
    const widget = widgets.get(id);
    if (!widget) return;
    widget.input.value = "";
    const token = await window.oneGiftChallenge();
    if (widgets.get(id) !== widget) return;
    widget.input.value = token;
    widget.callback(token);
  };
  window.turnstile = {
    render(container, options) {
      const id = "one-gift-" + (widgets.size + 1);
      const input = document.createElement("input");
      input.type = "hidden";
      input.name = "cf-turnstile-response";
      container.appendChild(input);
      widgets.set(id, { input, callback: options.callback });
      issue(id);
      return id;
    },
    reset(id) { issue(id); },
    remove(id) {
      widgets.get(id)?.input.remove();
      widgets.delete(id);
    },
  };
})();`;

export async function openVisitor(browser: Browser, providers: Providers) {
  const context = await browser.newContext();
  const page = await context.newPage();
  const escaped = await stubStripeAtTheNetwork(page);

  await page.exposeBinding("oneGiftCharge", (_source, secret: string) => {
    const { id, amount, status } = providers.stripe.confirm(secret);

    return { id, amount, status, last_payment_error: null };
  });
  await page.exposeBinding("oneGiftChallenge", () =>
    providers.challenge.issue(),
  );

  await page.route(
    (url) => url.hostname === "js.stripe.com",
    async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/javascript",
        body: CARD_FIELD,
      });
    },
  );
  await page.route(
    (url) => url.hostname === "challenges.cloudflare.com",
    async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/javascript",
        body: CHALLENGE_FIELD,
      });
    },
  );

  return { context, page, escaped };
}

const RECEIVED = "Your gift was received.";

export type Given = {
  email: string;
  first: string;
  last: string;
  anonymous?: boolean;
};

export async function giveAsGuest(page: Page, giver: Given) {
  await page.getByLabel("Email").fill(giver.email);
  await page.getByLabel("First name").fill(giver.first);
  await page.getByLabel("Last name").fill(giver.last);

  if (giver.anonymous) {
    await page
      .getByRole("checkbox", {
        name: "Give anonymously to the missionary and the public",
      })
      .check();
  }

  const give = page.getByRole("button", { name: /^Give \$/ });
  await expect(give).toBeEnabled();
  await give.click();
  await expect(page.getByRole("button", { name: "Check again" })).toBeVisible();
  await expect(page.getByText(RECEIVED)).toHaveCount(0);
}

export async function signInToPortal(
  page: Page,
  giver: { email: string; password: string },
  next: string,
) {
  await page.goto(`${surface.portal}/login?next=${encodeURIComponent(next)}`);
  await page.getByLabel("Email").fill(giver.email);
  await page.getByLabel("Password", { exact: true }).fill(giver.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL((url) => url.pathname === next);
}

export async function seeReceived(page: Page) {
  await page.getByRole("button", { name: "Check again" }).click();
  await expect(page.getByText(RECEIVED)).toBeVisible();
}

export async function notify(
  account: string,
  type: string,
  object: JsonObject,
  id = `evt_${randomUUID().replaceAll("-", "").slice(0, 24)}`,
) {
  const payload = JSON.stringify({
    id,
    object: "event",
    api_version: "2026-10-28.acacia",
    account,
    created: Math.floor(Date.now() / 1000),
    livemode: false,
    type,
    data: { object },
  });

  const at = Math.floor(Date.now() / 1000);

  const signature = createHmac(
    "sha256",
    requiredSetting("ONE_GIFT_WEBHOOK_SECRET"),
  )
    .update(`${at}.${payload}`)
    .digest("hex");

  const response = await fetch(
    `${surface.missionControl}/api/webhooks/stripe-payment-events`,
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "stripe-signature": `t=${at},v1=${signature}`,
      },
      body: payload,
    },
  );

  return { id, status: response.status, text: await response.text() };
}

export type Session = {
  context: BrowserContext;
  page: Page;
  data: () => Promise<ReturnType<typeof dataApi>>;
  ask: (
    path: string,
    data?: JsonObject,
    changed?: Record<string, string>,
  ) => Promise<APIResponse>;
  prove: () => Promise<void>;
};

export async function openSession(
  browser: Browser,
  world: OneGiftWorld,
  baseURL: string,
  person: Person,
): Promise<Session> {
  const context = await browser.newContext({ baseURL });
  const page = await context.newPage();
  await signIn(page, person.email, person.password);
  await expect(page.locator("[data-tenant-scope]").first()).toBeAttached();

  const scope = {
    ...(await documentScopeHeaders(page)),
    "x-asym-role-class": baseURL === surface.workspace ? "missionary" : "staff",
  };

  const headers = { ...scope, Origin: baseURL };

  return {
    context,
    page,
    data: async () =>
      dataApi(world, sessionAccessToken(await context.cookies()), scope),
    ask: async (path, data, changed = {}) => {
      const sent = { ...headers, ...changed };

      return await (data
        ? context.request.post(path, { headers: sent, data })
        : context.request.get(path, { headers: sent }));
    },
    prove: async () => {
      await proveStaffPassword(page, person.password);
    },
  };
}
