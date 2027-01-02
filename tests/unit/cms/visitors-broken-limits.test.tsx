// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, assert, describe, expect, it } from "vitest";

import { WorkerFrame } from "../../../apps/donor/app/(public)/(solid)/[[...cmsSlug]]/release-frames";
import {
  restorePublicCmsRpc,
  stubPublicCmsRpc,
} from "../../../packages/api/tests/fixtures/public-cms-rpc";
import { BROKEN_LIMITS, loadWithEveryLimit } from "../../fixtures/cms-capacity";
import { DonorPolicyBoundary } from "../apps/donor/donor-policy-navigation-fixture";

const HOST = "give.example.org";
const SITE = "00000000-0000-4000-8000-0000000000b1";
const OTHER_SITE = "00000000-0000-4000-8000-0000000000b2";
const RELEASE = "00000000-0000-4000-8000-0000000000a1";
const WORKER = "00000000-0000-4000-8000-0000000000c1";
const FUND = "00000000-0000-4000-8000-0000000000d1";
const PHOTO = "00000000-0000-4000-8000-0000000000e1";
const PICTURE = "00000000-0000-4000-8000-0000000000e2";

afterEach(() => {
  cleanup();
  restorePublicCmsRpc();
});

describe.each(BROKEN_LIMITS)("while every limit is %s, visitors", (limit) => {
  it("still see a worker's name, photo, story, updates and Give button", async () => {
    stubPublicCmsRpc([
      {
        worker_id: WORKER,
        photo_asset_id: PHOTO,
        name: "Alias ok",
        tagline: "Serving in the hills",
        story: "We dig wells.",
        updates: [
          {
            title: "Newest",
            content: JSON.stringify({
              type: "doc",
              content: [
                {
                  type: "paragraph",
                  content: [{ type: "text", text: "A new well." }],
                },
                {
                  type: "image",
                  attrs: { src: `/api/media/${PICTURE}`, alt: "The new well" },
                },
              ],
            }),
            created_at: "2026-12-01T10:00:00+00:00",
          },
        ],
      },
    ]);

    const { readPublicWorkerFrame, readPublicProjectFrame } =
      await loadWithEveryLimit(
        limit,
        () => import("../../../packages/api/src/cms/public/frames"),
      );

    const page = await WorkerFrame({
      readers: {
        readPublicWorkerFrame,
        readPublicProjectFrame,
        acceptedGivingTargets: async () => new Set([WORKER]),
      },
      host: HOST,
      path: "/w-ok",
      releaseId: RELEASE,
      pageTitle: "Serving in the hills",
    });

    assert.isNotNull(page);
    const { container } = render(page, { wrapper: DonorPolicyBoundary });

    expect(screen.getByRole("heading", { name: "Alias ok" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Newest" })).toBeTruthy();
    expect(screen.getByText("Serving in the hills")).toBeTruthy();
    expect(screen.getByText("We dig wells.")).toBeTruthy();
    expect(screen.getByText("A new well.")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Give to Alias ok" })).toBeTruthy();
    expect(
      [...container.querySelectorAll("img")].map(({ src, alt }) => [
        new URL(src).pathname,
        alt,
      ]),
    ).toEqual([
      [`/api/media/${PHOTO}`, ""],
      [`/api/media/${PICTURE}`, "The new well"],
    ]);
  });

  it("still see a project's name and note, on its page and in the giving list", async () => {
    stubPublicCmsRpc([
      { fund_id: FUND, name: "Clean water", public_note: "Three wells." },
    ]);

    const { frames, funds } = await loadWithEveryLimit(limit, async () => ({
      frames: await import("../../../packages/api/src/cms/public/frames"),
      funds:
        await import("../../../packages/api/src/donate/public-organization-funds"),
    }));

    await expect(
      frames.readPublicProjectFrame(HOST, "/p-ok", RELEASE),
    ).resolves.toEqual({
      fundId: FUND,
      name: "Clean water",
      publicNote: "Three wells.",
    });
    await expect(
      funds.listPublicOrganizationFundsForHost(HOST, () => async () => ({
        data: [{ id: FUND, name: "Clean water", public_note: "Three wells." }],
        error: null,
      })),
    ).resolves.toEqual([
      { id: FUND, name: "Clean water", publicNote: "Three wells." },
    ]);
  });

  it("still see the website's name and both menus with their links and groups", async () => {
    stubPublicCmsRpc([
      {
        name: "Harbor Light Mission",
        navigation: {
          label: "Main",
          items: [
            { label: "About us", href: "/about-us" },
            {
              kind: "group",
              label: "Our work",
              items: [
                { label: "Wells", href: "/wells" },
                { label: "Schools", href: "/schools" },
              ],
            },
          ],
          footer: {
            purpose: "footer",
            items: [
              { label: "Contact", href: "/contact" },
              {
                kind: "group",
                label: "Help",
                items: [{ label: "Questions", href: "/questions" }],
              },
            ],
          },
        },
        footer_credit: false,
        site_id: SITE,
        generation: 3,
      },
    ]);

    const { readPublicSite } = await loadWithEveryLimit(
      limit,
      () => import("../../../packages/api/src/cms/public/site"),
    );

    await expect(readPublicSite(HOST)).resolves.toMatchObject({
      name: "Harbor Light Mission",
      menu: [
        { label: "About us", href: "/about-us" },
        {
          label: "Our work",
          items: [
            { label: "Wells", href: "/wells" },
            { label: "Schools", href: "/schools" },
          ],
        },
      ],
      footerMenu: [
        { label: "Contact", href: "/contact" },
        { label: "Help", items: [{ label: "Questions", href: "/questions" }] },
      ],
    });
  });

  it("still see a form's questions and can answer them", async () => {
    const { formPreview, newPublicForm, PublicFormPreview } =
      await loadWithEveryLimit(limit, async () => ({
        ...(await import("../../../packages/lib/cms/public-form")),
        ...(await import("../../../packages/ui/components/public/blocks/public-form-preview")),
      }));

    const form = newPublicForm("general_inquiry");

    const { title, definition } = formPreview.parse({
      title: "Contact",
      definition: {
        ...form,
        introduction: "Write to us.",
        questions: [
          ...form.questions,
          {
            id: PHOTO,
            type: "single",
            label: "Which team?",
            help: "Choose one.",
            required: true,
            choices: [
              { id: WORKER, label: "Wells team" },
              { id: FUND, label: "Schools team" },
            ],
          },
          {
            id: PICTURE,
            type: "short",
            label: "Your town",
            help: "",
            required: true,
          },
        ],
      },
    });

    render(<PublicFormPreview title={title} definition={definition} />);

    for (const [label, value] of [
      ["Email for our reply", "sam@example.org"],
      ["How can we help?", "We would like to visit."],
      ["Your town", "Harbor"],
    ] as const) {
      fireEvent.change(screen.getByLabelText(label), { target: { value } });
    }

    fireEvent.click(screen.getByLabelText("Wells team"));
    fireEvent.click(screen.getByRole("button", { name: "Send message" }));

    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByText("Preview only. Nothing was sent.")).toBeTruthy();
  });

  it("are still sent on from an old address", async () => {
    stubPublicCmsRpc([
      { site_id: SITE, generation: 3, path: "/about/ministry/team" },
    ]);

    const { readPublicOldAddress } = await loadWithEveryLimit(
      limit,
      () => import("../../../packages/api/src/cms/public/old-address"),
    );

    await expect(
      readPublicOldAddress(HOST, "/old-team", { siteId: SITE, generation: 3 }),
    ).resolves.toEqual({ kind: "redirect", path: "/about/ministry/team" });
  });

  it("still see the trail above a page", async () => {
    const trail = [
      { path: "/about", title: "About" },
      { path: "/about/ministry", title: "Ministry" },
    ];

    stubPublicCmsRpc(trail);

    const { readPublicPageTrail } = await loadWithEveryLimit(
      limit,
      () => import("../../../packages/api/src/cms/public/trail"),
    );

    await expect(
      readPublicPageTrail(HOST, "/about/ministry/team"),
    ).resolves.toEqual(trail);
  });

  it("still come back to the page they signed in from", async () => {
    const { websiteAccountHref } = await loadWithEveryLimit(
      limit,
      () => import("../../../packages/api/src/auth/website-hand-off"),
    );

    const page = `https://${HOST}/about-us`;

    const link = websiteAccountHref({
      host: HOST,
      siteId: SITE,
      to: "login",
      returnUrl: page,
      env: {
        NODE_ENV: "production",
        NEXT_PUBLIC_DONOR_URL: "https://give.asymmetric.al",
      },
    });

    assert.isNotNull(link);
    expect(new URL(link).searchParams.get("return")).toBe(page);
  });

  it("never share a cache label between two websites", async () => {
    const { isValidPublicCacheTag, publicSiteGenerationTag } =
      await loadWithEveryLimit(
        limit,
        () => import("../../../packages/api/src/cms/public/cache-tags"),
      );

    const label = publicSiteGenerationTag(SITE, 3);

    expect(isValidPublicCacheTag(label)).toBe(true);
    expect(label).not.toBe(publicSiteGenerationTag(OTHER_SITE, 3));
  });
});
