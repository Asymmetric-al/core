import { vi } from "vitest";

export function serveGithub(
  unexpected: string[],
  routes: readonly string[],
  respond: (url: string, init: RequestInit) => Promise<Response | undefined>,
) {
  const pending = new Set(routes);

  let issued = false;

  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = input instanceof Request ? input.url : input.toString();
      const method = init.method ?? "GET";
      const request = `${method} ${url}`;

      if (
        !issued &&
        request ===
          "POST https://api.github.com/app/installations/42/access_tokens"
      ) {
        issued = true;

        return Response.json({ token: "test-token" }, { status: 201 });
      }

      if (
        new Headers(init.headers).get("authorization") ===
          "Bearer test-token" &&
        url.startsWith("https://api.github.com/") &&
        pending.delete(
          `${method} ${url.slice("https://api.github.com".length)}`,
        )
      ) {
        const response = await respond(url, init);

        if (response) {
          return response;
        }
      }

      unexpected.push(request);
      throw new Error(`Unexpected GitHub request: ${request}`);
    },
  );
}
