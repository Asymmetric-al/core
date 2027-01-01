import { z } from "zod";

import {
  supportAddressPath,
  supportMailService,
} from "./address-setup-answers";
import { typedMailboxSchema } from "./typed-mailbox";

export const saveAddressSetupSchema = z
  .object({
    requestId: z.guid(),
    setupId: z.guid().nullable(),
    expectedRevision: z.int().positive().nullable(),
    inboxId: z.string().min(1).max(200).nullable(),
    path: supportAddressPath.nullable(),
    publicAddress: typedMailboxSchema.nullable(),
    mailService: supportMailService.nullable(),
  })
  .refine(
    ({ setupId, expectedRevision }) =>
      (setupId === null) === (expectedRevision === null),
    { path: ["expectedRevision"], error: "Name the revision you saw." },
  )
  .refine(
    ({ path, publicAddress }) => path !== null || publicAddress === null,
    {
      path: ["path"],
      error: "Choose which address you want to use.",
    },
  );

export const addressSetupStepSchema = z.object({
  requestId: z.guid(),
  setupId: z.guid(),
  expectedRevision: z.int().positive(),
});

export const registerAddressSetupSchema = addressSetupStepSchema.extend({
  takesFromInboxId: z.string().min(1).max(200).nullable(),
});

export const letInOlderMailSchema = addressSetupStepSchema.extend({
  until: z.iso.datetime({ offset: true }),
  count: z.int().min(1).max(1000),
});
