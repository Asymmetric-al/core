import { existsSync, rmSync, writeFileSync } from "node:fs";

const stack = new URL(process.env.NEXT_PUBLIC_SUPABASE_URL);

const outage = process.env.PUBLIC_RELEASE_OUTAGE_FILE;

rmSync(outage, { force: true });

const original = globalThis.fetch;

if (
  stack.protocol === "http:" &&
  ["127.0.0.1", "localhost", "[::1]"].includes(stack.hostname)
) {
  globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input);

    if (
      url.origin === stack.origin &&
      url.pathname.startsWith("/auth/v1/") &&
      existsSync(outage)
    ) {
      writeFileSync(outage, "refused");

      return Response.json({ message: "Unavailable" }, { status: 503 });
    }

    return await original(input, init);
  };
}
