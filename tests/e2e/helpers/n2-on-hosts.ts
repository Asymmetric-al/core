export function requestsOffName(
  entries: Iterable<string>,
  supabaseUrl: string | undefined,
): string[] {
  const allowed = `${new URL(supabaseUrl ?? "").host} fetch GET /rest/v1/profiles false`;

  return [...entries].filter((entry) => entry !== allowed);
}
