import { listSupportMoves } from "../adapter/supabase";
import { toApiErrorResponse, withSupportHubAccess } from "../route-helpers";

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  return await withSupportHubAccess(request, async () => {
    try {
      const { id: inboxId } = await context.params;
      const moves = await listSupportMoves({ inboxId });

      return Response.json({ inboxId, moves });
    } catch (error) {
      return toApiErrorResponse(error, "Failed to load inbox move history.");
    }
  });
}
