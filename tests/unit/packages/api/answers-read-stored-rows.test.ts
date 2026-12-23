import { describe, expect, it } from "vitest";

import { contributionGridRowSchema } from "../../../../packages/api/src/admin/contributions/answers";
import { buildContributionGridRow } from "../../../../packages/api/src/admin/contributions/model";
import { shownGiver } from "./admin/contribution-giver-fixture";
import {
  moderationCommentsAnswerSchema,
  moderationPostsAnswerSchema,
} from "../../../../packages/api/src/admin/moderation-answers";
import {
  emailTemplateSavedAnswerSchema,
  emailTemplatesAnswerSchema,
} from "../../../../packages/api/src/email/template-answers";
import { pdfTemplatesAnswerSchema } from "../../../../packages/api/src/pdf-templates/answers";

import type { Json } from "@asym/database/types";

function storedGift(created_at: string | null, updated_at: string | null) {
  return buildContributionGridRow({
    giver: shownGiver(),
    donation: {
      id: "donation-legacy",
      donor_id: null,
      missionary_id: null,
      fund_id: null,
      amount: 75,
      currency: "usd",
      status: "succeeded",
      donation_type: null,
      payment_method: null,
      is_recurring: null,
      recurring_interval: null,
      notes: null,
      stripe_payment_intent_id: null,
      gift_date: "2026-04-01",
      campaign_id: null,
      pledge_id: null,
      processed_at: null,
      completed_at: null,
      failed_at: null,
      error_code: null,
      error_message: null,
      stripe_charge_id: null,
      refunded_at: null,
      refund_amount: 0,
      source: null,
      created_at,
      updated_at,
    },
    donor: null,
    profile: null,
    fund: null,
    missionary: null,
  });
}

const postedPost = {
  id: "post-1",
  title: "News",
  content: "<p>Hello</p>",
  post_type: "Update",
  status: "published",
  visibility: "public",
  created_at: "2026-06-01T00:00:00.000Z",
  author: null,
};

function pdfRow(overrides: Record<string, Json>) {
  return {
    id: "pdf-1",
    tenant_id: "tenant-1",
    name: "Receipt",
    description: null,
    thumbnail: null,
    design: { body: {} },
    html: null,
    category: "donation_receipt",
    page_size: "Letter",
    orientation: "portrait",
    margins: { top: 1, right: 1, bottom: 1, left: 1 },
    tags: [],
    status: "draft",
    is_default: false,
    engine: "unlayer",
    native_schema_version: null,
    native_template_current_draft_version_id: null,
    native_template_current_published_version_id: null,
    legacy_unlayer_project_id: null,
    migration_status: "not_started",
    migration_report: {},
    created_by: null,
    created_at: "2026-06-01T00:00:00.000Z",
    updated_at: "2026-06-01T00:00:00.000Z",
    ...overrides,
  };
}

function emailRow(overrides: Record<string, Json>) {
  return {
    id: "email-1",
    tenant_id: "tenant-1",
    name: "Welcome",
    description: null,
    category: "transactional",
    builder: "react_email",
    builder_version: null,
    design_json: {},
    html_content: null,
    html_exported_at: null,
    text_content: null,
    text_exported_at: null,
    editor_metadata: {},
    legacy_unlayer_project_id: null,
    default_subject: null,
    default_preheader: null,
    is_active: true,
    is_system: false,
    version: 1,
    created_at: "2026-06-01T00:00:00.000Z",
    updated_at: "2026-06-01T00:00:00.000Z",
    created_by: null,
    ...overrides,
  };
}

function emailVersion(overrides: Record<string, Json>) {
  return {
    id: "version-1",
    template_id: "email-1",
    tenant_id: "tenant-1",
    version: 1,
    builder: "react_email",
    builder_version: null,
    design_json: {},
    html_content: null,
    text_content: null,
    subject: null,
    preheader: null,
    editor_metadata: {},
    created_at: "2026-06-01T00:00:00.000Z",
    created_by: null,
    ...overrides,
  };
}

describe("An answer reader takes every row its database stores", () => {
  it("reads a gift whose created and updated times are null, with both unavailable", () => {
    const parsed = contributionGridRowSchema.safeParse(storedGift(null, null));

    expect(parsed.success).toBe(true);
    expect(parsed.data?.createdAt).toBeNull();
    expect(parsed.data?.updatedAt).toBeNull();
  });

  it("reads a legacy post whose content, type, status, visibility and time are null, beside a posted one", () => {
    const parsed = moderationPostsAnswerSchema.safeParse({
      posts: [
        postedPost,
        {
          ...postedPost,
          id: "post-legacy",
          content: null,
          post_type: null,
          status: null,
          visibility: null,
          created_at: null,
        },
      ],
      total: 2,
      stats: { total: 2, flagged: 0, hidden: 0 },
    });

    expect(parsed.success).toBe(true);
    expect(parsed.data?.posts.map((post) => post.id)).toEqual([
      "post-1",
      "post-legacy",
    ]);
  });

  it("reads a comment whose time is null", () => {
    const parsed = moderationCommentsAnswerSchema.safeParse({
      comments: [
        { id: "comment-1", content: "Amen", created_at: null, author: null },
      ],
      total: 1,
    });

    expect(parsed.success).toBe(true);
  });

  it("keeps a legacy PDF template row whose settings are null or unsupported, with each of them unavailable", () => {
    const parsed = pdfTemplatesAnswerSchema.safeParse({
      success: true,
      templates: [
        pdfRow({}),
        pdfRow({
          id: "pdf-legacy",
          page_size: null,
          orientation: "sideways",
          margins: null,
          tags: null,
          status: null,
          is_default: null,
          created_at: null,
          updated_at: null,
          design: [],
          migration_report: "legacy",
        }),
        pdfRow({
          id: "pdf-odd",
          page_size: "Tabloid",
          margins: { top: "1in" },
          status: "retired",
          design: "legacy",
        }),
      ],
    });

    expect(parsed.success).toBe(true);
    const [, legacy, odd] = parsed.data?.templates ?? [];
    expect(legacy).toMatchObject({
      id: "pdf-legacy",
      page_size: null,
      orientation: null,
      margins: null,
      tags: null,
      status: null,
      is_default: null,
      created_at: null,
      updated_at: null,
    });
    expect(odd).toMatchObject({
      id: "pdf-odd",
      page_size: null,
      orientation: "portrait",
      margins: null,
      status: null,
    });
  });

  it("reads email templates and versions whose design or editor metadata is an array or a scalar", () => {
    const list = emailTemplatesAnswerSchema.safeParse({
      success: true,
      templates: [
        emailRow({}),
        emailRow({ id: "email-array", design_json: [], editor_metadata: [] }),
        emailRow({ id: "email-scalar", design_json: 3, editor_metadata: "x" }),
      ],
    });

    const saved = emailTemplateSavedAnswerSchema.safeParse({
      success: true,
      template: emailRow({ design_json: "legacy" }),
      version: emailVersion({ design_json: [1], editor_metadata: false }),
    });

    expect(list.success).toBe(true);
    expect(list.data?.templates).toHaveLength(3);
    expect(saved.success).toBe(true);
  });
});
