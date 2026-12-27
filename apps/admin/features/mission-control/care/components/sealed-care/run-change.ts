import { toast } from "sonner";

export function sealedCareFailure(error: Error, fallback: string): string {
  return "status" in error && Number(error.status) < 500
    ? error.message
    : fallback;
}

export async function runChange(
  change: () => Promise<{ changed: boolean }>,
  { done, failure }: { done: string; failure: string },
): Promise<boolean> {
  try {
    await change();
    toast.success(done);

    return true;
  } catch (error) {
    toast.error(
      error instanceof Error ? sealedCareFailure(error, failure) : failure,
    );

    return false;
  }
}
