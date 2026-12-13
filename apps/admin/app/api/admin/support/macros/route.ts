import {
  listSupportMacros,
  readJsonBody,
  withSupportHubAccess,
  saveSupportMacro,
  toApiErrorResponse,
} from "@asym/api/admin/support-hub";
import { saveMacroSchema } from "@asym/api/admin/support-hub/schemas";

export async function GET(request: Request) {
  return await withSupportHubAccess(request, async () => {
    try {
      const macros = await listSupportMacros();

      return Response.json({ macros });
    } catch (error) {
      return toApiErrorResponse(error, "Failed to list macros.");
    }
  });
}

export async function POST(request: Request) {
  return await withSupportHubAccess(request, async () => {
    const body = await readJsonBody(request, saveMacroSchema);

    if (!body.ok) {
      return body.response;
    }

    try {
      const macro = await saveSupportMacro(body.body);

      return Response.json({ macro }, { status: 201 });
    } catch (error) {
      return toApiErrorResponse(error, "Failed to save macro.");
    }
  });
}
