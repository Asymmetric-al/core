import { readdirSync, readFileSync } from "node:fs";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createSignInVisit } from "./sign-in-visit";
import { HOST_A, TENANT_A } from "./sign-in-world";
import {
  accountAddressMail,
  accountClaimMail,
  addressChangeCurrentMail,
  addressChangedMail,
  addressChangeNewMail,
  invitationMail,
  monthlyGiftProofMail,
  recoveryMail,
  registrationMail,
  signInMail,
} from "../../../packages/api/src/auth/auth-mail";
import type { AuthMail } from "../../../packages/api/src/auth/auth-mail";
import { withDoorwayName } from "../../../packages/api/src/auth/doorway-name";
import { GET as answerHandOff } from "../../../packages/api/src/auth/hand-off";
import * as page from "../../../packages/api/src/auth/doorway-page";
import { doorwayProducer } from "../../../packages/api/src/auth/doorway-producers";
import type { AuthMailPurpose } from "../../../packages/api/src/identity/auth-mail-store";

vi.hoisted(() => {
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "fixture-sender-key");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://core.example.test");
});

const NAME = "Bethel Mission";
const URL_TEXT = `https://${HOST_A}/auth/link/S#v1.V`;
const OTHERS = /asym|give hope/i;
const SOURCES = new URL("../../../packages/api/src/auth/", import.meta.url);

const KINDS = [
  "recovery",
  "registration",
  "invitation",
  "address_change_current",
  "address_change_new",
  "account_claim",
  "monthly_gift_proof",
];

const place = { path: "/auth/link/S", csrf: "c" };

const VIEWS = {
  refusedView: page.refusedView("/login"),
  replayedView: page.replayedView("/login"),
  unavailableView: page.unavailableView("/login"),
  busyView: page.busyView,
  unfinishedView: page.unfinishedView("/login"),
  otherAccountView: page.otherAccountView(place, "Sign out first."),
  signOutFailedView: page.signOutFailedView(place),
} satisfies Record<string, page.DoorwayView>;

const MAILS: Record<AuthMailPurpose, AuthMail> = {
  auth_recovery: recoveryMail(NAME, URL_TEXT),
  auth_registration: registrationMail(NAME, URL_TEXT),
  auth_invitation: invitationMail(NAME, URL_TEXT, "staff"),
  auth_address_change_current: addressChangeCurrentMail(NAME, URL_TEXT),
  auth_address_change_new: addressChangeNewMail(NAME, URL_TEXT),
  auth_address_changed: addressChangedMail(NAME),
  auth_account_claim: accountClaimMail(NAME, URL_TEXT),
  auth_monthly_gift_proof: monthlyGiftProofMail(NAME, URL_TEXT),
  auth_account_address: accountAddressMail(NAME, URL_TEXT),
  auth_sign_in: signInMail(NAME, URL_TEXT, "01234567"),
};

function request(tenant: string | null = TENANT_A) {
  const headers = new Headers({
    host: HOST_A,
    "x-asym-role-class": "donor",
  });

  if (tenant !== null) {
    headers.set("x-asym-account-tenant", tenant);
  }

  return new Request(`https://${HOST_A}/auth/link/S`, { headers });
}

const shown = async (view: page.DoorwayView, tenant?: string | null) =>
  await (
    await withDoorwayName(request(tenant), async () =>
      page.doorwayResponse(view),
    )
  ).text();

const without = (html: string) => html.replace(/<style[\s\S]*?<\/style>/, "");

function expectBranded(html: string, why: string) {
  expect(html, why).toMatch(new RegExp(`<title>[^<]+ \\| ${NAME}</title>`));
  expect(html, why).toContain(`<p class="organization">${NAME}</p><h1>`);
  expect(without(html), why).not.toMatch(OTHERS);
}

let visit: ReturnType<typeof createSignInVisit>;

beforeEach(() => {
  visit = createSignInVisit();
  visit.install();
  visit.world.names.set(TENANT_A, NAME);
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(async () => {
  await visit.settle();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("whose name the identity pages and mails of an organization's address carry (AL-2671 FR-59)", () => {
  it("names the organization in the title and above the heading of every view", async () => {
    const exported = Object.keys(page).filter((name) => name.endsWith("View"));
    expect(Object.keys(VIEWS).toSorted()).toEqual(exported.toSorted());

    for (const [name, view] of Object.entries(VIEWS)) {
      expectBranded(await shown(view), name);
    }
  });

  it("names it on the first page of every kind of link", async () => {
    const listed = readFileSync(
      new URL("doorway-producers.ts", SOURCES),
      "utf-8",
    ).match(/\w+Producer\.kind/g);

    expect(listed).toHaveLength(KINDS.length);

    for (const kind of KINDS) {
      const producer = doorwayProducer(kind);

      const context: page.DoorwayContext = {
        request: request(),
        selector: "S",
        path: place.path,
        recoveryPath: "/login",
        tenantId: TENANT_A,
        nameGeneration: 0,
        surface: "donor_account",
        landingId: "L",
        csrf: place.csrf,
      };

      const html = await (
        await visit.inRequest(context.request, (asked) =>
          withDoorwayName(asked, async () =>
            page.doorwayResponse((await producer?.landing(context)) ?? null),
          ),
        )
      ).text();

      expectBranded(html, kind);
    }
  });

  it("names it on the pages a person meets on the way: the button, a used link, a busy provider and a return link that could not be checked", async () => {
    const link = await visit.askForMail("donor@example.test");
    expectBranded(await (await visit.openLink(link)).text(), "the button");
    visit.world.verify.push("busy", "busy", "busy");
    expectBranded(await (await visit.pressLink(link)).text(), "busy");
    await visit.pressLink(link);
    expectBranded(await (await visit.pressLink(link)).text(), "used");

    vi.stubEnv("PUBLIC_RELEASES_ENABLED", "true");

    const back = new URLSearchParams({
      site: "a1a1a1a1-0000-4000-8000-000000000001",
      return: "https://bethel.example/give",
    });

    const handOff = await visit.inRequest(
      new Request(`https://${HOST_A}/auth/hand-off?${back.toString()}`, {
        headers: request().headers,
      }),
      answerHandOff,
    );

    const unchecked = await handOff.text();
    expect(unchecked).toContain("We couldn’t check the return link");
    expectBranded(unchecked, "the return link");
  });

  it("writes every page through the one place that adds the name", () => {
    const writers = readdirSync(SOURCES).filter(
      (file) =>
        file.endsWith(".ts") &&
        readFileSync(new URL(file, SOURCES), "utf-8").includes("text/html"),
    );

    expect(writers).toEqual(["doorway-page.ts"]);
  });

  it("shows neutral words where the name cannot be read, and today's page on the shared address", async () => {
    visit.world.names.set(TENANT_A, "");
    const unreadable = await shown(page.busyView);
    const shared = await shown(page.busyView, null);

    for (const html of [unreadable, shared]) {
      expect(html).toContain(`<title>${page.busyView.title}</title>`);
      expect(html).not.toContain('class="organization"');
      expect(without(html)).not.toMatch(OTHERS);
    }
  });

  it("names it in the subject and the text of every mail to a donor", () => {
    for (const [purpose, mail] of Object.entries(MAILS)) {
      const parts =
        purpose === "auth_invitation" ? [mail.text] : [mail.subject, mail.text];

      for (const part of parts) {
        expect(part, purpose).toContain(NAME);
      }

      expect(
        `${mail.subject}${mail.text}${mail.html}`.replaceAll(HOST_A, ""),
        purpose,
      ).not.toMatch(OTHERS);
    }
  });
});
