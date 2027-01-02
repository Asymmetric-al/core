type Lane = "public" | "staff" | "background";

type Basis =
  | { readonly kind: "decided" | "inherited"; readonly source: string }
  | {
      readonly kind: "measured";
      readonly date: string;
      readonly commit: string;
      readonly machine: string;
      readonly command: string;
    };

export type Budget = {
  readonly lane: Lane;
  readonly unit: string;
  readonly limit: number;
  readonly owner: string;
  readonly basis: Basis;
};

export const NOT_MEASURED = "not measured";

type NotMeasured = typeof NOT_MEASURED;

type Target = {
  readonly value: number;
  readonly bound: "at most" | "at least";
};

type Result = {
  readonly value: number;
  readonly place: "local" | "production";
  readonly date: string;
  readonly commit: string;
  readonly environment: string;
  readonly command: string;
  readonly sampleSize: number;
};

export type Cell =
  | NotMeasured
  | {
      readonly target: Target | NotMeasured;
      readonly result: Result | NotMeasured;
    };

export const COHORTS = ["minimum", "typical", "measuredMaximum"] as const;

export type Cohort = (typeof COHORTS)[number];

type Cells = Readonly<Record<string, Cell>>;

export type CapacityProfile = {
  readonly version: number;
  readonly budgets: Readonly<Record<string, Budget>>;
  readonly cohorts: Readonly<Record<Cohort, Readonly<Record<Lane, Cells>>>>;
};

const decided = (source: string): Basis => ({ kind: "decided", source });
const inherited = (source: string): Basis => ({ kind: "inherited", source });

const budgets = {
  "page.sections": {
    lane: "staff",
    unit: "sections",
    limit: 50,
    owner: "apps/admin/src/cms/publish-serializer.ts",
    basis: decided(
      "AL-1416, docs/ops/phase-evidence/2026-12-29_website-capacity.md",
    ),
  },
  "page.textCharacters": {
    lane: "staff",
    unit: "characters",
    limit: 100_000,
    owner: "apps/admin/src/cms/publish-serializer.ts",
    basis: decided(
      "AL-1416, docs/ops/phase-evidence/2026-12-29_website-capacity.md",
    ),
  },
  "page.textDepth": {
    lane: "staff",
    unit: "levels",
    limit: 32,
    owner: "apps/admin/src/cms/publish-serializer.ts",
    basis: decided(
      "AL-1416, docs/ops/phase-evidence/2026-12-29_website-capacity.md",
    ),
  },
  "page.pictures": {
    lane: "staff",
    unit: "pictures",
    limit: 100,
    owner: "apps/admin/src/cms/publish-serializer.ts",
    basis: decided(
      "AL-1416, docs/ops/phase-evidence/2026-12-29_website-capacity.md",
    ),
  },
  "page.publishedBytes": {
    lane: "staff",
    unit: "bytes",
    limit: 1_048_576,
    owner: "apps/admin/src/cms/publish-serializer.ts",
    basis: decided(
      "AL-1416, docs/ops/phase-evidence/2026-12-29_website-capacity.md",
    ),
  },
  "page.addressParts": {
    lane: "staff",
    unit: "parts",
    limit: 10,
    owner: "apps/admin/src/cms/publish-serializer.ts",
    basis: inherited("AL-2671"),
  },
  "page.addressCharacters": {
    lane: "staff",
    unit: "characters",
    limit: 200,
    owner: "apps/admin/src/cms/publish-serializer.ts",
    basis: inherited("AL-2671"),
  },
  "page.addressPartCharacters": {
    lane: "staff",
    unit: "characters",
    limit: 80,
    owner: "apps/admin/src/cms/publish-serializer.ts",
    basis: inherited("AL-2671"),
  },
  "section.headingCharacters": {
    lane: "staff",
    unit: "characters",
    limit: 120,
    owner: "apps/admin/src/cms/page-repeaters.ts",
    basis: inherited("AL-1359"),
  },
  "section.introductionCharacters": {
    lane: "staff",
    unit: "characters",
    limit: 300,
    owner: "apps/admin/src/cms/page-repeaters.ts",
    basis: inherited("AL-1359"),
  },
  "cards.items": {
    lane: "staff",
    unit: "items",
    limit: 12,
    owner: "apps/admin/src/cms/page-repeaters.ts",
    basis: inherited("AL-1359"),
  },
  "cards.titleCharacters": {
    lane: "staff",
    unit: "characters",
    limit: 120,
    owner: "apps/admin/src/cms/page-repeaters.ts",
    basis: inherited("AL-1359"),
  },
  "cards.textCharacters": {
    lane: "staff",
    unit: "characters",
    limit: 600,
    owner: "apps/admin/src/cms/page-repeaters.ts",
    basis: inherited("AL-1359"),
  },
  "cards.linkLabelCharacters": {
    lane: "staff",
    unit: "characters",
    limit: 120,
    owner: "apps/admin/src/cms/page-repeaters.ts",
    basis: inherited("AL-1359"),
  },
  "cards.linkAddressCharacters": {
    lane: "staff",
    unit: "characters",
    limit: 2048,
    owner: "apps/admin/src/cms/page-repeaters.ts",
    basis: inherited("AL-1359"),
  },
  "faq.items": {
    lane: "staff",
    unit: "items",
    limit: 30,
    owner: "apps/admin/src/cms/page-repeaters.ts",
    basis: inherited("AL-1359"),
  },
  "faq.questionCharacters": {
    lane: "staff",
    unit: "characters",
    limit: 300,
    owner: "apps/admin/src/cms/page-repeaters.ts",
    basis: inherited("AL-1359"),
  },
  "faq.answerCharacters": {
    lane: "staff",
    unit: "characters",
    limit: 2000,
    owner: "apps/admin/src/cms/page-repeaters.ts",
    basis: inherited("AL-1359"),
  },
  "impactStats.items": {
    lane: "staff",
    unit: "items",
    limit: 8,
    owner: "apps/admin/src/cms/page-repeaters.ts",
    basis: inherited("AL-1359"),
  },
  "impactStats.labelCharacters": {
    lane: "staff",
    unit: "characters",
    limit: 120,
    owner: "apps/admin/src/cms/page-repeaters.ts",
    basis: inherited("AL-1359"),
  },
  "impactStats.valueCharacters": {
    lane: "staff",
    unit: "characters",
    limit: 40,
    owner: "apps/admin/src/cms/page-repeaters.ts",
    basis: inherited("AL-1359"),
  },
  "impactStats.descriptionCharacters": {
    lane: "staff",
    unit: "characters",
    limit: 300,
    owner: "apps/admin/src/cms/page-repeaters.ts",
    basis: inherited("AL-1359"),
  },
  "video.startSeconds": {
    lane: "staff",
    unit: "seconds",
    limit: 86_400,
    owner: "packages/database/cms-video.ts",
    basis: inherited("AL-1361"),
  },
  "video.titleCharacters": {
    lane: "staff",
    unit: "characters",
    limit: 120,
    owner: "packages/database/cms-video.ts",
    basis: inherited("AL-1361"),
  },
  "menu.previewBytes": {
    lane: "staff",
    unit: "bytes",
    limit: 65_536,
    owner: "database function public.web_studio_menu_preview",
    basis: inherited("AL-1357"),
  },
  "menu.typedLinks": {
    lane: "staff",
    unit: "links",
    limit: 500,
    owner: "database function public.web_studio_links_to_page",
    basis: inherited("AL-1357"),
  },
  "menu.primaryItems": {
    lane: "staff",
    unit: "items",
    limit: 6,
    owner: "packages/lib/cms/public-menu.ts",
    basis: inherited("AL-1356"),
  },
  "menu.olderPrimaryItems": {
    lane: "staff",
    unit: "items",
    limit: 12,
    owner: "packages/lib/cms/public-menu.ts",
    basis: inherited("AL-1356"),
  },
  "menu.footerItems": {
    lane: "staff",
    unit: "items",
    limit: 4,
    owner: "packages/lib/cms/public-menu.ts",
    basis: inherited("AL-1356"),
  },
  "menu.groupLinks": {
    lane: "staff",
    unit: "links",
    limit: 8,
    owner: "packages/lib/cms/public-menu.ts",
    basis: inherited("AL-1356"),
  },
  "menu.links": {
    lane: "staff",
    unit: "links",
    limit: 24,
    owner: "packages/lib/cms/public-menu.ts",
    basis: inherited("AL-1356"),
  },
  "menu.labelCharacters": {
    lane: "staff",
    unit: "characters",
    limit: 60,
    owner: "packages/lib/cms/public-menu.ts",
    basis: inherited("AL-1356"),
  },
  "form.extraQuestions": {
    lane: "staff",
    unit: "questions",
    limit: 5,
    owner: "packages/lib/cms/public-form.ts",
    basis: inherited("AL-1382"),
  },
  "form.choices": {
    lane: "staff",
    unit: "choices",
    limit: 12,
    owner: "packages/lib/cms/public-form.ts",
    basis: inherited("AL-1382"),
  },
  "form.shortAnswerCharacters": {
    lane: "public",
    unit: "characters",
    limit: 200,
    owner: "packages/lib/cms/public-form.ts",
    basis: inherited("AL-1382"),
  },
  "form.longAnswerCharacters": {
    lane: "public",
    unit: "characters",
    limit: 10_000,
    owner: "packages/lib/cms/public-form.ts",
    basis: inherited("AL-1382"),
  },
  "form.titleCharacters": {
    lane: "staff",
    unit: "characters",
    limit: 200,
    owner: "packages/lib/cms/public-form.ts",
    basis: inherited("AL-1382"),
  },
  "form.introductionCharacters": {
    lane: "staff",
    unit: "characters",
    limit: 1000,
    owner: "packages/lib/cms/public-form.ts",
    basis: inherited("AL-1382"),
  },
  "form.questionCharacters": {
    lane: "staff",
    unit: "characters",
    limit: 200,
    owner: "packages/lib/cms/public-form.ts",
    basis: inherited("AL-1382"),
  },
  "form.helpCharacters": {
    lane: "staff",
    unit: "characters",
    limit: 500,
    owner: "packages/lib/cms/public-form.ts",
    basis: inherited("AL-1382"),
  },
  "form.choiceCharacters": {
    lane: "staff",
    unit: "characters",
    limit: 120,
    owner: "packages/lib/cms/public-form.ts",
    basis: inherited("AL-1382"),
  },
  "form.buttonCharacters": {
    lane: "staff",
    unit: "characters",
    limit: 60,
    owner: "packages/lib/cms/public-form.ts",
    basis: inherited("AL-1382"),
  },
  "form.confirmationCharacters": {
    lane: "staff",
    unit: "characters",
    limit: 500,
    owner: "packages/lib/cms/public-form.ts",
    basis: inherited("AL-1382"),
  },
  "picture.uploadBytes": {
    lane: "staff",
    unit: "bytes",
    limit: 15_728_640,
    owner: "packages/api/src/storage/media-constants.ts",
    basis: decided("ADR-0231"),
  },
  "picture.pixels": {
    lane: "staff",
    unit: "pixels",
    limit: 25_000_000,
    owner: "packages/api/src/storage/media-constants.ts",
    basis: decided("ADR-0231"),
  },
  "picture.variantBytes": {
    lane: "staff",
    unit: "bytes",
    limit: 4_194_304,
    owner: "packages/api/src/storage/media-constants.ts",
    basis: inherited("AL-1389"),
  },
  "picture.transforms": {
    lane: "staff",
    unit: "at once per server process",
    limit: 1,
    owner: "packages/api/src/storage/media-constants.ts",
    basis: {
      kind: "measured",
      date: "2026-12-29",
      commit: "35d86a8452e6431861d6821f9bd83e5635d6c4e6",
      machine: "Local shared machine, 24 processor cores",
      command:
        "docs/ops/phase-evidence/2026-12-29_web-studio-picture-preparation.md, Repeat the measurement",
    },
  },
  "picture.textCharacters": {
    lane: "staff",
    unit: "characters",
    limit: 500,
    owner: "packages/api/src/cms/media/receipt.ts",
    basis: inherited("AL-1388"),
  },
  "picture.reasonCharacters": {
    lane: "staff",
    unit: "characters",
    limit: 500,
    owner: "packages/api/src/cms/media/contain.ts",
    basis: inherited("AL-2680"),
  },
  "picture.answerRequestTime": {
    lane: "staff",
    unit: "milliseconds",
    limit: 10_000,
    owner: "apps/admin/src/cms-ui/web-studio/media/PicturePanel.tsx",
    basis: inherited("AL-1390"),
  },
  "picture.openUploads": {
    lane: "staff",
    unit: "uploads per person",
    limit: 50,
    owner: "database function tenant_guard.start_cms_media_upload",
    basis: inherited("AL-1388"),
  },
  "picture.resumeHours": {
    lane: "staff",
    unit: "hours",
    limit: 24,
    owner: "database function tenant_guard.start_cms_media_upload",
    basis: inherited("AL-1388"),
  },
  "picture.statusHours": {
    lane: "staff",
    unit: "hours",
    limit: 48,
    owner: "database function tenant_guard.cms_media_uploads",
    basis: inherited("AL-1389"),
  },
  "picture.statusRows": {
    lane: "staff",
    unit: "rows",
    limit: 100,
    owner: "packages/api/src/cms/media/reads.ts",
    basis: inherited("AL-1388"),
  },
  "picture.lookupRows": {
    lane: "staff",
    unit: "rows",
    limit: 100,
    owner: "packages/api/src/cms/media/picture-use.ts",
    basis: inherited("AL-1390"),
  },
  "picture.serviceFailures": {
    lane: "staff",
    unit: "failures",
    limit: 3,
    owner: "database function private.picture_progress",
    basis: inherited("AL-1389"),
  },
  "picture.preparationTime": {
    lane: "staff",
    unit: "milliseconds",
    limit: 110_000,
    owner: "packages/api/src/storage/media-store.ts",
    basis: inherited("AL-1389"),
  },
  "picture.attemptTime": {
    lane: "staff",
    unit: "milliseconds",
    limit: 120_000,
    owner: "database function public.cms_media_preparation",
    basis: inherited("AL-1389"),
  },
  "picture.finishRequestTime": {
    lane: "staff",
    unit: "milliseconds",
    limit: 125_000,
    owner: "apps/admin/src/cms-ui/web-studio/media/media-upload.ts",
    basis: inherited("AL-1389"),
  },
  "picture.transformWaitTime": {
    lane: "staff",
    unit: "milliseconds",
    limit: 60_000,
    owner: "packages/api/src/storage/media-store.ts",
    basis: inherited("AL-1389"),
  },
  "picture.storageReadTime": {
    lane: "staff",
    unit: "milliseconds",
    limit: 15_000,
    owner: "packages/api/src/storage/media-store.ts",
    basis: inherited("AL-1389"),
  },
  "picture.parallelProbes": {
    lane: "staff",
    unit: "probes per request",
    limit: 4,
    owner: "packages/api/src/cms/media/status.ts",
    basis: inherited("AL-1388"),
  },
  "picture.probeTime": {
    lane: "staff",
    unit: "milliseconds",
    limit: 12_000,
    owner: "packages/api/src/cms/media/status.ts",
    basis: inherited("AL-1388"),
  },
  "picture.statusRequestTime": {
    lane: "staff",
    unit: "milliseconds",
    limit: 20_000,
    owner: "apps/admin/src/cms-ui/web-studio/media/media-upload.ts",
    basis: inherited("AL-1388"),
  },
  "history.pageRows": {
    lane: "staff",
    unit: "entries per history window",
    limit: 20,
    owner: "apps/admin/src/cms/ports/page-history-port.ts",
    basis: inherited("AL-1349"),
  },
  "history.releaseRows": {
    lane: "staff",
    unit: "release rows per history window",
    limit: 1000,
    owner: "packages/api/src/cms/publish/page-history.ts",
    basis: inherited("AL-1346"),
  },
  "history.protectedVersions": {
    lane: "staff",
    unit: "publication or protection entries per document",
    limit: 100_000,
    owner: "apps/admin/src/cms/ports/service-port.ts",
    basis: inherited("AL-1346"),
  },
  "history.pruneAbove": {
    lane: "background",
    unit: "ordinary versions",
    limit: 120,
    owner: "apps/admin/src/cms/ports/page-history-port.ts",
    basis: inherited("AL-1349"),
  },
  "history.keepVersions": {
    lane: "background",
    unit: "ordinary versions",
    limit: 100,
    owner: "apps/admin/src/cms/ports/page-history-port.ts",
    basis: decided("D12"),
  },
  "history.batchRows": {
    lane: "background",
    unit: "rows",
    limit: 200,
    owner: "apps/admin/src/cms/ports/page-history-port.ts",
    basis: inherited("AL-1349"),
  },
  "history.checkpointDays": {
    lane: "background",
    unit: "days",
    limit: 30,
    owner: "apps/admin/src/cms/ports/page-history-port.ts",
    basis: inherited("AL-1349"),
  },
  "history.publishedMonths": {
    lane: "background",
    unit: "calendar months",
    limit: 12,
    owner: "packages/api/src/cms/publish/page-history.ts",
    basis: inherited("AL-1349"),
  },
  "folder.treeRows": {
    lane: "staff",
    unit: "folders",
    limit: 300,
    owner: "apps/admin/src/cms/folders/folder-store.ts",
    basis: decided(
      "AL-1416: keep the complete tree within the 300-folder library fixture",
    ),
  },
  "folder.depth": {
    lane: "staff",
    unit: "levels",
    limit: 5,
    owner: "apps/admin/src/cms/folders/name-rules.ts",
    basis: decided("D18"),
  },
  "folder.nameCharacters": {
    lane: "staff",
    unit: "characters",
    limit: 100,
    owner: "apps/admin/src/cms/folders/name-rules.ts",
    basis: inherited("AL-1376"),
  },
  "folder.moveItems": {
    lane: "staff",
    unit: "items",
    limit: 100,
    owner: "apps/admin/src/cms/folders/service.ts",
    basis: inherited("AL-1376"),
  },
  "save.requestTime": {
    lane: "staff",
    unit: "milliseconds",
    limit: 30_000,
    owner: "apps/admin/src/cms-ui/web-studio/shell/web-studio-document-save.ts",
    basis: inherited("AL-1349"),
  },
  "save.createRequestTime": {
    lane: "staff",
    unit: "milliseconds",
    limit: 10_000,
    owner:
      "apps/admin/src/cms-ui/web-studio/shell/web-studio-create-command.ts",
    basis: inherited("AL-1349"),
  },
  "save.createRetryTime": {
    lane: "staff",
    unit: "milliseconds",
    limit: 20_000,
    owner:
      "apps/admin/src/cms-ui/web-studio/shell/web-studio-create-command.ts",
    basis: inherited("AL-1347"),
  },
  "save.correctionRetryTime": {
    lane: "staff",
    unit: "milliseconds",
    limit: 10_000,
    owner:
      "apps/admin/src/cms-ui/web-studio/shell/web-studio-document-create.ts",
    basis: inherited("AL-1349"),
  },
  "save.departureMinutes": {
    lane: "background",
    unit: "minutes",
    limit: 15,
    owner: "apps/admin/src/cms/ports/service-port.ts",
    basis: inherited("AL-2671"),
  },
  "save.cachedTexts": {
    lane: "staff",
    unit: "documents",
    limit: 10,
    owner: "apps/admin/src/cms-ui/web-studio/shell/web-studio-saved-texts.tsx",
    basis: inherited("AL-2671"),
  },
  "save.retryTime": {
    lane: "staff",
    unit: "milliseconds",
    limit: 300_000,
    owner: "apps/admin/src/cms-ui/web-studio/shell/web-studio-save-status.ts",
    basis: inherited("AL-1349"),
  },
  "save.corrections": {
    lane: "staff",
    unit: "tries",
    limit: 3,
    owner: "apps/admin/src/cms-ui/web-studio/shell/web-studio-save-status.ts",
    basis: inherited("AL-1349"),
  },
  "save.editLockSeconds": {
    lane: "staff",
    unit: "seconds",
    limit: 300,
    owner: "apps/admin/src/cms/tenancy/page-rules.ts",
    basis: decided("D12"),
  },
  "save.receiptDays": {
    lane: "background",
    unit: "days",
    limit: 2,
    owner: "database function cms.prune_save_receipts",
    basis: inherited("AL-1347"),
  },
  "save.createReceiptDays": {
    lane: "background",
    unit: "days",
    limit: 30,
    owner: "database function cms.prune_save_receipts",
    basis: inherited("AL-1347"),
  },
  "save.prunedReceipts": {
    lane: "background",
    unit: "rows",
    limit: 50,
    owner: "database function cms.prune_save_receipts",
    basis: inherited("AL-1347"),
  },
  "publish.openConfirmations": {
    lane: "staff",
    unit: "open per organization",
    limit: 40,
    owner: "database function private.limit_open_publish_intents",
    basis: decided(
      "AL-1416, docs/ops/phase-evidence/2026-12-29_website-capacity.md",
    ),
  },
  "publish.confirmationTime": {
    lane: "staff",
    unit: "milliseconds",
    limit: 300_000,
    owner: "database function tenant_guard.request_site_publish",
    basis: inherited("AL-1351"),
  },
  "publish.confirmationRequestTime": {
    lane: "staff",
    unit: "milliseconds",
    limit: 10_000,
    owner:
      "apps/admin/src/cms-ui/web-studio/collections/shared/document-workspace/release-confirmation.ts",
    basis: inherited("AL-1351"),
  },
  "publish.confirmationRetryTime": {
    lane: "staff",
    unit: "milliseconds",
    limit: 15_000,
    owner:
      "apps/admin/src/cms-ui/web-studio/collections/shared/document-workspace/release-confirmation.ts",
    basis: inherited("AL-1351"),
  },
  "publish.liveReadTime": {
    lane: "staff",
    unit: "milliseconds",
    limit: 5000,
    owner:
      "apps/admin/src/cms-ui/web-studio/collections/shared/document-workspace/release-confirmation.ts",
    basis: inherited("AL-1351"),
  },
  "publish.reasonCharacters": {
    lane: "staff",
    unit: "characters",
    limit: 500,
    owner: "apps/admin/src/cms/publish-endpoints.ts",
    basis: inherited("AL-2680"),
  },
  "publish.branchPages": {
    lane: "staff",
    unit: "pages",
    limit: 2000,
    owner: "database function private.move_site_page_branch",
    basis: decided("AL-1354, Phase 23 D2 proof 5"),
  },
  "publish.branchReviewRows": {
    lane: "staff",
    unit: "rows",
    limit: 100,
    owner: "database function tenant_guard.review_site_page_branch",
    basis: inherited("AL-1354"),
  },
  "publish.branchBlockers": {
    lane: "staff",
    unit: "rows",
    limit: 10,
    owner: "database function private.move_site_page_branch",
    basis: inherited("AL-1354"),
  },
  "publish.branchSearchCharacters": {
    lane: "staff",
    unit: "characters",
    limit: 200,
    owner: "apps/admin/src/cms/publish-endpoints.ts",
    basis: inherited("AL-1354"),
  },
  "publish.linkPaths": {
    lane: "staff",
    unit: "paths",
    limit: 500,
    owner: "database function public.web_studio_page_links",
    basis: inherited("AL-1354"),
  },
  "publish.livePageRows": {
    lane: "staff",
    unit: "rows",
    limit: 1000,
    owner: "apps/admin/src/cms/tenancy/core-session.ts",
    basis: inherited("AL-1354"),
  },
  "publish.branchRequestTime": {
    lane: "staff",
    unit: "milliseconds",
    limit: 10_000,
    owner:
      "apps/admin/src/cms-ui/web-studio/collections/shared/document-workspace/publish-controls.tsx",
    basis: inherited("AL-1354"),
  },
  "publish.standingRows": {
    lane: "staff",
    unit: "rows",
    limit: 100,
    owner: "packages/api/src/cms/publish/page-publication.ts",
    basis: inherited("AL-2671"),
  },
  "address.targetRows": {
    lane: "staff",
    unit: "rows",
    limit: 5,
    owner: "database function public.web_studio_address_targets",
    basis: inherited("AL-1355"),
  },
  "address.historyRows": {
    lane: "staff",
    unit: "rows",
    limit: 20,
    owner: "database function public.web_studio_old_addresses",
    basis: inherited("AL-1355"),
  },
  "address.searchCharacters": {
    lane: "staff",
    unit: "characters",
    limit: 200,
    owner: "database function public.web_studio_address_targets",
    basis: inherited("AL-1355"),
  },
  "address.requestTime": {
    lane: "staff",
    unit: "milliseconds",
    limit: 10_000,
    owner:
      "apps/admin/src/cms-ui/web-studio/collections/shared/document-workspace/address-target.tsx",
    basis: inherited("AL-1355"),
  },
  "studio.listRows": {
    lane: "staff",
    unit: "rows",
    limit: 100,
    owner: "apps/admin/src/cms/web-studio-api-route.ts",
    basis: decided(
      "AL-1416, docs/ops/phase-evidence/2026-12-29_website-capacity.md",
    ),
  },
  "studio.activityRows": {
    lane: "staff",
    unit: "rows",
    limit: 5,
    owner: "apps/admin/src/cms-ui/web-studio/dashboard/dashboard-documents.ts",
    basis: inherited("eb0e0c00e4, AL-2679"),
  },
  "studio.dashboardRows": {
    lane: "staff",
    unit: "rows per list",
    limit: 6,
    owner: "apps/admin/src/cms-ui/web-studio/dashboard/load-dashboard-data.ts",
    basis: inherited("26302de8af, AL-2671"),
  },
  "studio.sitePages": {
    lane: "staff",
    unit: "pages per website",
    limit: 10_000,
    owner: "apps/admin/src/cms/page-order-endpoint.ts",
    basis: inherited("AL-1354"),
  },
  "public.readTime": {
    lane: "public",
    unit: "milliseconds",
    limit: 3000,
    owner: "packages/auth/verified-name.ts",
    basis: decided("packages/auth/docs/adr/0015"),
  },
  "public.siteNameCharacters": {
    lane: "public",
    unit: "characters",
    limit: 160,
    owner: "packages/api/src/admin/sites/contract.ts",
    basis: inherited("AL-2676"),
  },
  "public.cacheTagBytes": {
    lane: "public",
    unit: "bytes",
    limit: 256,
    owner: "packages/api/src/cms/public/cache-tags.ts",
    basis: inherited("AL-2680"),
  },
  "public.cacheSegmentCharacters": {
    lane: "public",
    unit: "characters",
    limit: 64,
    owner: "packages/api/src/cms/public/cache-tags.ts",
    basis: inherited("AL-522"),
  },
  "public.workerNameCharacters": {
    lane: "public",
    unit: "characters",
    limit: 240,
    owner: "packages/api/src/cms/public/frames.ts",
    basis: inherited("AL-2680"),
  },
  "public.taglineCharacters": {
    lane: "public",
    unit: "characters",
    limit: 300,
    owner: "packages/api/src/cms/public/frames.ts",
    basis: inherited("AL-2680"),
  },
  "public.updateTitleCharacters": {
    lane: "public",
    unit: "characters",
    limit: 300,
    owner: "packages/api/src/cms/public/frames.ts",
    basis: inherited("AL-2680"),
  },
  "public.projectNameCharacters": {
    lane: "public",
    unit: "characters",
    limit: 160,
    owner: "packages/api/src/cms/public/frames.ts",
    basis: inherited("AL-2680"),
  },
  "public.projectNoteCharacters": {
    lane: "public",
    unit: "characters",
    limit: 500,
    owner: "packages/api/src/cms/public/frames.ts",
    basis: inherited("AL-2680"),
  },
  "public.workerUpdates": {
    lane: "public",
    unit: "updates",
    limit: 3,
    owner: "packages/api/src/cms/public/frames.ts",
    basis: inherited("AL-2680"),
  },
  "public.updateParagraphs": {
    lane: "public",
    unit: "paragraphs",
    limit: 40,
    owner: "packages/api/src/cms/public/frames.ts",
    basis: inherited("AL-2680"),
  },
  "public.paragraphCharacters": {
    lane: "public",
    unit: "characters",
    limit: 4000,
    owner: "packages/api/src/cms/public/frames.ts",
    basis: inherited("AL-2680"),
  },
  "public.updatePictures": {
    lane: "public",
    unit: "pictures",
    limit: 10,
    owner: "packages/api/src/cms/public/frames.ts",
    basis: inherited("AL-2680"),
  },
  "public.pictureTextCharacters": {
    lane: "public",
    unit: "characters",
    limit: 500,
    owner: "packages/api/src/cms/public/frames.ts",
    basis: inherited("AL-2680"),
  },
  "public.returnAddressCharacters": {
    lane: "public",
    unit: "characters",
    limit: 2048,
    owner: "packages/api/src/cms/public/website-links.ts",
    basis: inherited("AL-2680"),
  },
  "purge.delayDays": {
    lane: "background",
    unit: "days",
    limit: 35,
    owner: "packages/api/src/storage/media-constants.ts",
    basis: decided("ADR-0231"),
  },
  "purge.batchRows": {
    lane: "background",
    unit: "rows",
    limit: 50,
    owner: "packages/api/src/storage/media-store.ts",
    basis: inherited("AL-2679"),
  },
  "purge.leaseSeconds": {
    lane: "background",
    unit: "seconds",
    limit: 900,
    owner: "packages/api/src/storage/media-store.ts",
    basis: inherited("AL-2679"),
  },
  "purge.parallelRuns": {
    lane: "background",
    unit: "runs",
    limit: 1,
    owner: "packages/api/src/workflows/functions/media-purge.ts",
    basis: inherited("AL-2679"),
  },
} satisfies Record<string, Budget>;

export type BudgetName = keyof typeof budgets;

const visitorCeilings = {
  "largest contentful paint (ms, 75th percentile)": 2500,
  "interaction to next paint (ms, 75th percentile)": 200,
  "cumulative layout shift (75th percentile)": 0.1,
};

export const FIXED_CEILINGS: ReadonlyMap<string, number> = new Map(
  ["phone", "computer"].flatMap((device) =>
    Object.entries(visitorCeilings).map(
      ([name, ceiling]) => [`visitor, ${device}: ${name}`, ceiling] as const,
    ),
  ),
);

const visitorCells: Cells = Object.fromEntries(
  [...FIXED_CEILINGS].map(([cell, value]) => [
    cell,
    { target: { value, bound: "at most" }, result: NOT_MEASURED },
  ]),
);

const outcomes = [
  "latency",
  "tail latency",
  "throughput",
  "queue age",
  "freshness",
  "correctness",
  "errors",
  "availability",
  "storage growth",
  "database queries",
  "database connections",
  "recovery",
  "fairness",
  "headroom",
  "unit cost",
];

const situations = [
  "warm",
  "cold",
  "cache miss",
  "deployment",
  "migration",
  "sustained",
  "burst",
  "correlated peak",
  "noisy neighbor",
  "abuse",
  "slow dependency",
  "partial outage",
  "recovery",
  "rollback",
];

const work: Record<Lane, { surfaces: string[]; workload: string[] }> = {
  public: {
    surfaces: [
      "public pages",
      "public search",
      "picture delivery",
      "form acceptance",
    ],
    workload: [
      "domains",
      "locales",
      "public sessions",
      "places",
      "devices",
      "networks",
      "dynamic sources",
      "items in one list",
      "search entries",
    ],
  },
  staff: {
    surfaces: [
      "lists",
      "page tree",
      "search",
      "open",
      "save",
      "autosave",
      "history",
      "preview",
      "release validation",
      "release preparation",
      "release activation",
      "rollback",
      "picture upload",
    ],
    workload: [
      "organizations",
      "websites",
      "pages",
      "page tree depth",
      "source records",
      "menus",
      "redirects",
      "versions",
      "autosaves",
      "reusable sections",
      "topics",
      "forms",
      "saved views",
      "trash",
      "presentation packages",
      "presentation variants",
      "pictures",
      "picture bytes",
      "picture pixels",
      "editors at once",
      "tabs at once",
      "previews",
      "releases",
    ],
  },
  background: {
    surfaces: [
      "public convergence",
      "reindex",
      "scheduling",
      "picture preparation",
      "form routing",
      "operational recovery",
    ],
    workload: [
      "schedules",
      "imports",
      "exports",
      "picture renditions",
      "reconciliation",
    ],
  },
};

function cellsOf(lane: Lane) {
  const { surfaces, workload } = work[lane];

  const names = [
    ...workload.map((name) => `workload: ${name}`),
    ...surfaces.flatMap((surface) =>
      outcomes.map((outcome) => `${surface}: ${outcome}`),
    ),
    ...situations.map((name) => `situation: ${name}`),
  ];

  const cells = new Map<string, Cell>(
    names.map((name) => [name, NOT_MEASURED] as const),
  );

  return Object.fromEntries(
    lane === "public" ? [...cells, ...Object.entries(visitorCells)] : cells,
  );
}

const unmeasured = {
  public: cellsOf("public"),
  staff: cellsOf("staff"),
  background: cellsOf("background"),
};

export const REQUIRED_CELLS: Readonly<Record<Lane, readonly string[]>> = {
  public: Object.keys(unmeasured.public),
  staff: Object.keys(unmeasured.staff),
  background: Object.keys(unmeasured.background),
};

export const CAPACITY_PROFILE = {
  version: 4,
  budgets,
  cohorts: {
    minimum: unmeasured,
    typical: unmeasured,
    measuredMaximum: unmeasured,
  },
} satisfies CapacityProfile;

export function budgetLimit(name: BudgetName): number {
  const { limit } = budgets[name];

  return Number.isSafeInteger(limit) && limit > 0 ? limit : 0;
}

export const SAFE_LIMITS = {
  "form.buttonCharacters": 60,
  "form.choiceCharacters": 120,
  "form.choices": 12,
  "form.confirmationCharacters": 500,
  "form.extraQuestions": 5,
  "form.helpCharacters": 500,
  "form.introductionCharacters": 1000,
  "form.longAnswerCharacters": 10_000,
  "form.questionCharacters": 200,
  "form.shortAnswerCharacters": 200,
  "form.titleCharacters": 200,
  "menu.footerItems": 4,
  "menu.groupLinks": 8,
  "menu.labelCharacters": 60,
  "menu.links": 24,
  "menu.olderPrimaryItems": 12,
  "menu.primaryItems": 6,
  "page.addressCharacters": 200,
  "page.addressPartCharacters": 80,
  "page.addressParts": 10,
  "picture.pixels": 25_000_000,
  "picture.reasonCharacters": 500,
  "picture.transforms": 1,
  "picture.uploadBytes": 15_728_640,
  "picture.variantBytes": 4_194_304,
  "public.cacheSegmentCharacters": 64,
  "public.cacheTagBytes": 256,
  "public.paragraphCharacters": 4000,
  "public.pictureTextCharacters": 500,
  "public.projectNameCharacters": 160,
  "public.projectNoteCharacters": 500,
  "public.returnAddressCharacters": 2048,
  "public.siteNameCharacters": 160,
  "public.taglineCharacters": 300,
  "public.updateParagraphs": 40,
  "public.updatePictures": 10,
  "public.updateTitleCharacters": 300,
  "public.workerNameCharacters": 240,
  "public.workerUpdates": 3,
  "publish.confirmationRequestTime": 10_000,
  "publish.confirmationRetryTime": 15_000,
  "publish.confirmationTime": 300_000,
  "publish.reasonCharacters": 500,
} as const satisfies Partial<Record<BudgetName, number>>;

export function safeLimit(name: keyof typeof SAFE_LIMITS): number {
  return budgetLimit(name) || SAFE_LIMITS[name];
}

export function requireLimit(name: BudgetName): number {
  const limit = budgetLimit(name);

  if (limit === 0) {
    throw new Error(`The limit ${name} is broken. This work did not start.`);
  }

  return limit;
}

export function withinBudget(
  name: BudgetName,
  value: number | null | undefined,
):
  | { ok: true }
  | { ok: false; limit: number; value: number | null | undefined } {
  const { limit } = budgets[name];

  return value !== null &&
    value !== undefined &&
    budgetLimit(name) > 0 &&
    value >= 0 &&
    value <= limit
    ? { ok: true }
    : { ok: false, limit, value };
}
