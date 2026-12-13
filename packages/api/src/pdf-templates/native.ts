import {
  DocumentTemplateV1Schema,
  UnlayerUnsupportedFeatureSchema,
} from "@asym/pdf-template-schema";
import { NextResponse } from "next/server";
import { z } from "zod";

import { type NativePreviewAnswer, type NativeRenderAnswer } from "./answers";
import {
  createCorePdfSecurityContext,
  createCorePdfStudioAdapter,
  createNativePdfStudioMigrationReport,
} from "./native-adapter";
import { readPdfTemplate } from "./store";
import { ensureJsonBody } from "../shared/http-errors";
import { withOperation } from "../shared/with-operation";

const jsonRecordSchema = z.record(z.string(), z.unknown());

const previewRequestSchema = z.object({
  template: z.unknown(),
  dataContext: jsonRecordSchema.optional(),
  previewId: z.string().min(1).max(160).optional(),
});

const renderRequestSchema = previewRequestSchema.extend({
  renderId: z.string().min(1).max(160),
});

const migrationReportRequestSchema = z.object({
  templateId: z.string().uuid(),
  unsupportedFeatures: z.unknown().optional(),
});

// The local PDF package owns this schema and its Zod runtime independently.
const unsupportedFeaturesSchema =
  UnlayerUnsupportedFeatureSchema.array().optional();

export const POST_NATIVE_PREVIEW = withOperation(
  async ({ auth, request, sessionClient }) => {
    const body = previewRequestSchema.parse(await ensureJsonBody(request));
    const template = DocumentTemplateV1Schema.parse(body.template);

    const adapter = createCorePdfStudioAdapter({
      auth,
      client: sessionClient,
    });

    const result = await adapter.previewTemplate({
      context: createCorePdfSecurityContext(auth),
      dataContext: body.dataContext,
      previewId: body.previewId,
      template,
    });

    return NextResponse.json(
      { success: true, ...result } satisfies NativePreviewAnswer,
      { status: 200 },
    );
  },
  { tenantAdministrator: true },
);

export const POST_NATIVE_RENDER = withOperation(
  async ({ auth, request, sessionClient }) => {
    const body = renderRequestSchema.parse(await ensureJsonBody(request));
    const template = DocumentTemplateV1Schema.parse(body.template);

    const adapter = createCorePdfStudioAdapter({
      auth,
      client: sessionClient,
    });

    const result = await adapter.renderTemplate({
      context: createCorePdfSecurityContext(auth),
      dataContext: body.dataContext,
      renderId: body.renderId,
      template,
    });

    return NextResponse.json(
      { success: true, ...result } satisfies NativeRenderAnswer,
      { status: 200 },
    );
  },
  { tenantAdministrator: true },
);

export const POST_NATIVE_MIGRATION_REPORT = withOperation(
  async ({ auth, request, sessionClient }) => {
    const body = migrationReportRequestSchema.parse(
      await ensureJsonBody(request),
    );

    const unsupportedFeatures = unsupportedFeaturesSchema.parse(
      body.unsupportedFeatures,
    );

    const row = await readPdfTemplate(
      sessionClient,
      auth.tenantId,
      body.templateId,
    );

    if (!row) {
      return NextResponse.json(
        { success: false, error: "PDF template not found" },
        { status: 404 },
      );
    }

    const report = createNativePdfStudioMigrationReport({
      createdAt: new Date().toISOString(),
      createdByActorId: auth.userId,
      row,
      unsupportedFeatures,
    });

    return NextResponse.json({ success: true, report }, { status: 200 });
  },
  { tenantAdministrator: true },
);
