import {
  createBearerSupabaseClient,
  getAuthContext,
  hasContextRoleClass,
  requireAuth,
} from "@asym/auth/context";
import { NextResponse } from "next/server";

import {
  getBearerToken,
  readForm,
  uploadOnce,
  validateImageFile,
} from "./image";
import { editorImagePath, isEditorImagePurpose } from "../editor-images/key";
import { ApiHttpError, toErrorResponse } from "../shared/http-errors";

const EDITOR_IMAGES_BUCKET = "document-uploads";

export async function adminPOST(request: Request) {
  try {
    const token = getBearerToken(request);
    if (!token) throw new ApiHttpError(401, "Unauthorized");

    const client = createBearerSupabaseClient(token);
    if (!client) {
      throw new ApiHttpError(503, "Image upload is not configured.");
    }

    const ctx = await getAuthContext(request);
    requireAuth(ctx);

    const form = await readForm(request);
    const purpose = form.get("purpose");
    if (!isEditorImagePurpose(purpose)) {
      throw new ApiHttpError(
        400,
        "Image purpose must be care-thread or care-note.",
      );
    }
    if (!hasContextRoleClass(ctx, "staff")) {
      throw new ApiHttpError(403, "Forbidden");
    }
    const file = await validateImageFile(form.get("file"));

    const path = editorImagePath({
      tenantId: ctx.tenantId,
      userId: ctx.userId,
      type: file.type,
    });
    const storage = client.storage.from(EDITOR_IMAGES_BUCKET);
    await uploadOnce(storage, path, file);

    const { data } = storage.getPublicUrl(path);
    return NextResponse.json({ url: data.publicUrl, path }, { status: 201 });
  } catch (error) {
    return toErrorResponse(error);
  }
}
