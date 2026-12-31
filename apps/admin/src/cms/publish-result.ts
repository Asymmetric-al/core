import { z } from "zod";

const position = z.enum(["current", "replaced", "withdrawn"]).nullable();
const revision = z.number().int().positive().nullable();

export const publishReceipt = z.object({
  tenantId: z.guid(),
  siteId: z.guid(),
  intentId: z.guid(),
  pageReleaseId: z.guid().nullable(),
  navigationReleaseId: z.guid().nullable(),
  pageHeadRevision: revision,
  navigationHeadRevision: revision,
  reach: z.enum(["listed", "link_only"]),
  path: z.string().nullable(),
  alreadyFulfilled: z.boolean(),
});

const published = z
  .object({
    status: z.literal("published"),
    publishedAt: z.iso.datetime({ offset: true }),
    pageReleaseId: z.guid().nullable(),
    navigationReleaseId: z.guid().nullable(),
    pageHeadRevision: revision,
    navigationHeadRevision: revision,
    pageState: position,
    navigationState: position,
  })
  .refine(
    (value) =>
      (value.pageReleaseId !== null || value.navigationReleaseId !== null) &&
      (value.pageReleaseId === null) === (value.pageState === null) &&
      (value.navigationReleaseId === null) ===
        (value.navigationState === null) &&
      (value.pageReleaseId === null) === (value.pageHeadRevision === null) &&
      (value.navigationReleaseId === null) ===
        (value.navigationHeadRevision === null),
  );

export const publishResult = z.discriminatedUnion("status", [
  published,
  z.object({ status: z.literal("pending") }),
  z.object({ status: z.literal("expired") }),
  z.object({ status: z.literal("not_published") }),
]);

export const withdrawalResult = z.discriminatedUnion("status", [
  z.object({
    status: z.literal("withdrawn"),
    withdrawnReleaseId: z.guid(),
    replaced: z.boolean(),
  }),
  z.object({
    status: z.literal("not_withdrawn"),
    movedToReleaseId: z.guid().optional(),
  }),
]);
