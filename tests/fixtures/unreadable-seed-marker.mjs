const guardedFetch = globalThis.fetch;

globalThis.fetch = async function fetch(input, init) {
  const request = new Request(input, init);
  const marker = `${process.env.NEXT_PUBLIC_SUPABASE_URL}/rest/v1/rpc/platform_health`;

  if (request.method === "POST" && request.url === marker) {
    return Response.json(
      { message: "marker fixture unavailable" },
      { status: 503 },
    );
  }

  return guardedFetch(request);
};
