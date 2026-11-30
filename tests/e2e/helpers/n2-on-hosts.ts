export function requestsOffName(
  entries: Iterable<string>,
  supabaseUrl: string | undefined,
): string[] {
  void supabaseUrl;
  return [...entries].filter(
    (entry) => !/^\S+ fetch GET \/rest\/v1\/\S+ false$/.test(entry),
  );
}
