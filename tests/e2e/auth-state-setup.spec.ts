import { execFile } from "node:child_process";
import { once } from "node:events";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import path from "node:path";

import { expect, test } from "@playwright/test";
import { z } from "zod";

import { TENANTS } from "./helpers/tenant-address";

const setup = path.resolve("tests/e2e/global-setup.ts");
const empty = { cookies: [], origins: [] };

async function runSetup(directory: string, env: Partial<NodeJS.ProcessEnv>) {
  await new Promise<void>((resolve, reject) => {
    execFile(
      "bun",
      [
        "--no-env-file",
        "-e",
        `import setup from ${JSON.stringify(setup)}; await setup();`,
      ],
      {
        cwd: directory,
        env: {
          NODE_ENV: "test",
          PATH: process.env.PATH,
          HOME: process.env.HOME,
          PLAYWRIGHT_BROWSERS_PATH: process.env.PLAYWRIGHT_BROWSERS_PATH,
          E2E_ADMIN_EMAIL: "admin@example.test",
          E2E_DONOR_EMAIL: "donor@example.test",
          DEMO_PASSWORD: "fixture-password",
          ...env,
        },
        timeout: 20_000,
      },
      (error) => {
        if (error) {
          reject(new Error(error.message, { cause: error }));
        } else {
          resolve();
        }
      },
    );
  });
}

async function states(directory: string) {
  return await Promise.all(
    ["donor", "admin"].map(async (role) => {
      const file = path.join(directory, ".auth", `${role}.json`);
      const state: unknown = JSON.parse(await readFile(file, "utf-8"));

      return state;
    }),
  );
}

function loginServer() {
  return createServer((request, response) => {
    const pathname = request.url;

    if (pathname === "/login") {
      response.setHeader("content-type", "text/html");
      response.end(`<form>
        <label>Email<input id="email" type="email"></label>
        <label>Password<input id="password" type="password"></label>
        <button type="button" aria-label="Show password"></button>
        <button type="submit">Sign in</button>
        </form>
        <script>
          setTimeout(() => {
            const form = document.querySelector("form");
            form.reset();
            form.onsubmit = event => {
              event.preventDefault();
              if (document.querySelector("#password").value !== "fixture-password") return;
              location.assign(document.querySelector("#email").value === "admin@example.test" ? "/" : "/donor-dashboard");
            };
            fetch("/api/auth/session");
          }, 300);
        </script>`);

      return;
    }

    if (pathname === "/") {
      response.writeHead(307, { location: `/${TENANTS.second}` }).end();

      return;
    }

    if (pathname === "/donor-dashboard" || pathname === `/${TENANTS.second}`) {
      const scope = pathname === "/donor-dashboard" ? TENANTS.demo : pathname;
      response.setHeader("content-type", "text/html");
      response.setHeader("set-cookie", `scope=${scope}; Path=/`);
      response.end(
        `<span hidden data-tenant-scope="${scope}" data-tenant-assignment="active"></span>`,
      );

      return;
    }

    response.writeHead(204).end();
  });
}

test("setup waits for the login form, follows the tenant redirect and clears both roles on a tenant mismatch", async () => {
  const directory = test.info().outputPath("setup");
  await mkdir(directory, { recursive: true });
  const server = loginServer();

  server.listen(0, "127.0.0.1");
  await once(server, "listening");

  try {
    const { port } = z.object({ port: z.number() }).parse(server.address());
    const baseURL = `http://127.0.0.1:${port}`;

    const urls = {
      PLAYWRIGHT_DONOR_URL: baseURL,
      PLAYWRIGHT_ADMIN_URL: baseURL,
    };

    await runSetup(directory, { ...urls, E2E_ADMIN_TENANT_ID: TENANTS.second });
    expect(await states(directory)).toMatchObject([
      { cookies: [{ name: "scope", value: TENANTS.demo }] },
      { cookies: [{ name: "scope", value: `/${TENANTS.second}` }] },
    ]);

    await expect(
      runSetup(directory, { ...urls, E2E_DONOR_TENANT_ID: TENANTS.second }),
    ).rejects.toThrow(
      `Expected donor tenant ${TENANTS.second}, received ${TENANTS.demo}`,
    );
    expect(await states(directory)).toEqual([empty, empty]);

    await expect(runSetup(directory, urls)).rejects.toThrow(
      `Expected admin tenant /${TENANTS.demo}, received /${TENANTS.second}`,
    );
    expect(await states(directory)).toEqual([empty, empty]);
  } finally {
    server.close();
  }
});

test("bypass and explicit skip replace stale browser state without attempting a login", async () => {
  const directory = test.info().outputPath("setup");
  await mkdir(path.join(directory, ".auth"), { recursive: true });

  for (const env of [
    { E2E_AUTH_BYPASS: "true" },
    { E2E_AUTH_BYPASS: "1" },
    { SKIP_E2E_AUTH: "1" },
  ]) {
    for (const role of ["admin", "donor"]) {
      await writeFile(path.join(directory, ".auth", `${role}.json`), "stale");
    }

    await runSetup(directory, {
      PLAYWRIGHT_DONOR_URL: "invalid",
      PLAYWRIGHT_ADMIN_URL: "invalid",
      ...env,
    });
    expect(await states(directory)).toEqual([empty, empty]);
  }
});
