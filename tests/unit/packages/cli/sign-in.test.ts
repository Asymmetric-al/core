import { mkdir, readFile, readdir, stat, writeFile } from "node:fs/promises";
import { Server } from "node:net";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { makeSecret } from "../../../../packages/api/src/agent-access";
import {
  HOST,
  calls,
  given,
  refusal,
  replies,
} from "../api/agent-endpoint/endpoint-requests";
import {
  CORE,
  allows,
  asym,
  backTo,
  issued,
  knockAt,
  newHome,
  openCore,
  problemIn,
  refuses,
  toCore,
} from "./asym-and-core";

vi.hoisted(() => {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://example.supabase.co");
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "fixture-agents-key");
});

const LOGIN = `auth login --address ${HOST} --json`;

const OWNER_ONLY =
  process.platform === "win32" ? {} : { file: 0o600, folder: 0o700 };

const folderIn = (home: string) => path.join(home, ".config", "asym");

const LOCK = `${HOST}.lock`;

const namesIn = async (folder: string) =>
  (await readdir(folder).catch((): string[] => [])).toSorted();

const savedIn = (home: string) => namesIn(folderIn(home));

describe("AL-2898: a person connects the asym command line", () => {
  beforeEach(openCore);

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("connects after the person allowed it, and keeps the tokens for this user only", async () => {
    const home = await newHome();
    const login = await asym(home, LOGIN, { person: allows });

    expect(login).toMatchObject({ exit: 0, err: "" });
    expect(JSON.parse(login.out)).toEqual({
      address: HOST,
      connected: true,
      rights: ["accounting.view"],
      earlierConnection: "none",
    });
    expect(calls).toEqual(["exchange_agent_code"]);

    await expect(savedIn(home)).resolves.toEqual([`${HOST}.json`, LOCK]);
    const file = path.join(folderIn(home), `${HOST}.json`);
    const text = await readFile(file, "utf-8");
    expect(text).toContain("asyma_");
    expect(login.out).not.toContain("asyma_");
    expect({
      file: (await stat(file)).mode & 0o777,
      folder: (await stat(folderIn(home))).mode & 0o777,
    }).toMatchObject(OWNER_ONLY);

    const status = await asym(home, "auth status --json");
    expect(JSON.parse(status.out)).toEqual({
      connections: [{ address: HOST, rights: ["accounting.view"] }],
    });
  });

  it("connects with the address copied from Settings and uses the same file as the host", async () => {
    const home = await newHome();
    const address = `https://${HOST}/api/mcp`;

    const login = await asym(home, `auth login --address ${address}`, {
      person: allows,
    });

    expect(login).toMatchObject({ exit: 0, err: "" });
    expect(JSON.parse(login.out)).toMatchObject({ address: HOST });
    expect(given.get("exchange_agent_code")).toMatchObject({ p_address: HOST });
    await expect(savedIn(home)).resolves.toEqual([`${HOST}.json`, LOCK]);
    await expect(
      asym(home, `auth logout --address ${HOST}`),
    ).resolves.toMatchObject({
      exit: 0,
    });
  });

  it.each([
    `${HOST}/api/mcp`,
    `http://${HOST}/api/mcp`,
    `https://${HOST}/admin`,
    `https://${HOST}/api/mcp/`,
    `https://${HOST}/api/MCP`,
    `https://${HOST}//api/mcp`,
    `https://${HOST}/admin/../api/mcp`,
    `https://${HOST}/admin/%2e%2e/`,
    `https://${HOST}\\api\\mcp`,
    `https://${HOST}/api/mcp?next=1`,
    `https://${HOST}/api/mcp#`,
    `https://user@${HOST}/api/mcp`,
    `https://@${HOST}/api/mcp`,
    `https://${HOST}:443/api/mcp`,
    `https://${HOST}:8443/api/mcp`,
    "https://127.0.0.1/api/mcp",
  ])("rejects %s before discovery", async (address) => {
    const web = vi.fn(async () => new Response(null, { status: 404 }));

    const login = await asym(
      await newHome(),
      `auth login --address ${address}`,
      {
        web,
      },
    );

    expect(login).toMatchObject({ exit: 2, out: "" });
    expect(problemIn(login.err).code).toBe("invalid_input");
    expect(web).not.toHaveBeenCalled();
  });

  it("waits on this computer alone, and proves with the code what it asked the page for", async () => {
    const listened = vi.spyOn(Server.prototype, "listen");
    const asked: URLSearchParams[] = [];

    await asym(await newHome(), LOGIN, {
      person: async (page) => {
        asked.push(page.searchParams);

        return await allows(page);
      },
    });

    expect(listened.mock.calls).toEqual([[0, "127.0.0.1"]]);
    listened.mockRestore();

    const [page] = asked;
    expect(page?.get("code_challenge_method")).toBe("S256");
    expect(page?.get("resource")).toBe(`https://${HOST}/api/mcp`);
    expect(page?.get("state")).toMatch(/^[\w-]{43}$/);
    expect(given.get("exchange_agent_code")).toMatchObject({
      p_challenge: page?.get("code_challenge"),
      p_redirect_uri: page?.get("redirect_uri"),
      p_client_id: page?.get("client_id"),
      p_address: HOST,
    });
  });

  it("answers a request it can't read and goes on waiting", async () => {
    const statuses: number[] = [];

    const login = await asym(await newHome(), LOGIN, {
      person: async (page) => {
        for (const target of ["//", "/callback", "/favicon.ico"]) {
          statuses.push((await knockAt(page, target)).status);
        }

        return await allows(page);
      },
    });

    expect(statuses).toEqual([404, 404, 404]);
    expect(login.exit).toBe(0);
  });

  it("asks nobody while it can't write to its folder", async () => {
    const home = await newHome();
    const file = path.join(home, "a file");
    await writeFile(file, "");
    const asked: URL[] = [];

    const login = await asym(home, LOGIN, {
      env: { ASYM_CONFIG_DIR: path.join(file, "asym") },
      person: async (page) => {
        asked.push(page);

        return await allows(page);
      },
    });

    expect(login.exit).toBe(1);
    expect(problemIn(login.err)).toMatchObject({ code: "folder_not_usable" });
    expect(asked).toEqual([]);
    expect(calls).toEqual([]);
  });

  it("asks nobody while it can't use its lock file, and names it", async () => {
    const home = await newHome();
    await mkdir(folderIn(home), { recursive: true });
    const lock = path.join(folderIn(home), LOCK);
    await writeFile(lock, "not a lock");
    const person = vi.fn(allows);

    const login = await asym(home, LOGIN, { person });

    expect(login).toMatchObject({ exit: 1, out: "" });
    expect(problemIn(login.err)).toMatchObject({ code: "lock_not_usable" });
    expect(problemIn(login.err).message).toContain(lock);
    expect(person).not.toHaveBeenCalled();
    expect(calls).toEqual([]);
  });

  it("ends a connection at Core that it can't keep", async () => {
    const home = await newHome();
    const file = path.join(folderIn(home), `${HOST}.json`);

    const login = await asym(home, LOGIN, {
      person: async (page) => {
        await mkdir(path.join(file, "in the way"), { recursive: true });

        return await allows(page);
      },
    });

    expect(login).toMatchObject({ exit: 1, out: "" });
    expect(problemIn(login.err)).toMatchObject({ code: "not_kept" });
    expect(calls).toEqual([
      "exchange_agent_code",
      "end_agent_connection_by_token",
    ]);
    await expect(savedIn(home)).resolves.toEqual([`${HOST}.json`, LOCK]);

    const lost = await asym(await newHome(), LOGIN, {
      person: allows,
      web: async (url, init) => {
        if (url.endsWith("/oauth/revoke")) {
          throw new TypeError("fetch failed");
        }

        return await toCore(url, init);
      },
      env: { ASYM_CONFIG_DIR: folderIn(home) },
    });

    expect(lost.exit).toBe(1);
    const { code, suggestion } = problemIn(lost.err);
    expect(code).toBe("not_kept");
    expect(suggestion).toContain("Mission Control");
  });

  it("keeps its folder out of the current one", async () => {
    for (const [name, folder] of [
      ["XDG_CONFIG_HOME", ""],
      ["XDG_CONFIG_HOME", "here"],
      ["ASYM_CONFIG_DIR", ""],
    ] as const) {
      const home = await newHome();

      const login = await asym(home, LOGIN, {
        person: allows,
        env: { [name]: folder },
      });

      expect(login.exit).toBe(0);
      await expect(savedIn(home)).resolves.toEqual([`${HOST}.json`, LOCK]);
    }

    const home = await newHome();

    const xdg = await asym(home, LOGIN, {
      person: allows,
      env: { XDG_CONFIG_HOME: path.join(home, "mine") },
    });

    expect(xdg.exit).toBe(0);
    await expect(namesIn(path.join(home, "mine", "asym"))).resolves.toEqual([
      `${HOST}.json`,
      LOCK,
    ]);

    const relative = await asym(home, LOGIN, {
      person: allows,
      env: { ASYM_CONFIG_DIR: "here" },
    });

    expect(relative.exit).toBe(2);
  });

  it("ends the earlier connection when it connects again", async () => {
    const home = await newHome();
    await asym(home, LOGIN, { person: allows });
    calls.splice(0);

    const again = await asym(home, LOGIN, { person: allows });

    expect(JSON.parse(again.out)).toMatchObject({ earlierConnection: "ended" });
    expect(calls).toEqual([
      "exchange_agent_code",
      "end_agent_connection_by_token",
    ]);
  });

  it("says so when the earlier connection could not be ended", async () => {
    const home = await newHome();
    await asym(home, LOGIN, { person: allows });
    replies.set("end_agent_connection_by_token", new Error("no answer"));

    const again = await asym(home, LOGIN, { person: allows });

    expect(again.exit).toBe(0);
    expect(JSON.parse(again.out)).toMatchObject({
      earlierConnection: "still_open",
    });
  });

  it("stops with exit 12 when the person refuses, and keeps nothing", async () => {
    const home = await newHome();
    const login = await asym(home, LOGIN, { person: refuses });

    expect(login).toMatchObject({ exit: 12, out: "" });
    expect(problemIn(login.err)).toMatchObject({ code: "refused_by_person" });
    expect(calls).toEqual([]);
    await expect(savedIn(home)).resolves.toEqual([LOCK]);
  });

  it("stops with exit 10 when nobody answers in time", async () => {
    const login = await asym(await newHome(), `${LOGIN} --wait 1`);

    expect(login.exit).toBe(10);

    const { code, suggestion } = problemIn(login.err);
    expect(code).toBe("not_allowed_in_time");
    expect(suggestion).toContain(`asym auth login --address ${HOST}`);
    expect(calls).toEqual([]);
  });

  it.each([
    ["another state", { state: "guessed" }],
    ["another issuer", { iss: "https://elsewhere.example" }],
    ["no issuer", { iss: "" }],
    ["no code", { code: "" }],
  ])("takes no code that comes back with %s", async (_what, wrong) => {
    const statuses: (number | undefined)[] = [];

    const login = await asym(await newHome(), `${LOGIN} --wait 1`, {
      person: async (page) => {
        const answer = await backTo(page, {
          code: makeSecret("code").value,
          ...wrong,
        });

        statuses.push(answer.status);

        return answer;
      },
    });

    expect(statuses).toEqual([404]);
    expect(login.exit).toBe(10);
    expect(calls).toEqual([]);
  });

  it("still takes the right answer after a wrong one", async () => {
    const login = await asym(await newHome(), LOGIN, {
      person: async (page) => {
        await backTo(page, { code: "wrong", state: "guessed" });

        return await allows(page);
      },
    });

    expect(login.exit).toBe(0);
  });

  it("stops with exit 10 when Core doesn't take the code", async () => {
    replies.set("exchange_agent_code", refusal("credential"));
    const home = await newHome();
    const login = await asym(home, LOGIN, { person: allows });

    expect(login.exit).toBe(10);
    await expect(savedIn(home)).resolves.toEqual([LOCK]);
  });

  it("stops with exit 20 while connecting programs is switched off", async () => {
    vi.stubEnv("AGENT_CONNECTIONS_ENABLED", "false");
    const login = await asym(await newHome(), LOGIN, { person: allows });

    expect(login.exit).toBe(20);
    expect(problemIn(login.err)).toMatchObject({ code: "not_open" });
  });

  it.each([
    [
      "names another address",
      {
        resource: "https://elsewhere.example/api/mcp",
        authorization_servers: [CORE],
        scopes_supported: ["accounting.view"],
      },
    ],
    [
      "sends the person to an address without https",
      {
        resource: `https://${HOST}/api/mcp`,
        authorization_servers: ["http://admin.asymmetric.al"],
        scopes_supported: ["accounting.view"],
      },
    ],
    [
      "names two places to sign in",
      {
        resource: `https://${HOST}/api/mcp`,
        authorization_servers: [CORE, "https://elsewhere.example"],
        scopes_supported: ["accounting.view"],
      },
    ],
  ])("doesn't follow an address that %s", async (_what, body) => {
    const login = await asym(await newHome(), LOGIN, {
      person: allows,
      web: async (url, init) =>
        url.includes("oauth-protected-resource")
          ? Response.json(body)
          : await toCore(url, init),
    });

    expect(login.exit).toBe(1);
    expect(problemIn(login.err)).toMatchObject({ code: "unexpected_answer" });
    expect(calls).toEqual([]);
  });

  it.each([
    ["issuer", "https://elsewhere.example"],
    ["authorization_endpoint", "https://elsewhere.example/oauth/authorize"],
    ["token_endpoint", `${CORE}.elsewhere.example/oauth/token`],
    ["revocation_endpoint", "http://admin.asymmetric.al/oauth/revoke"],
  ])("trusts no %s outside the issuer", async (field, elsewhere) => {
    const login = await asym(await newHome(), LOGIN, {
      person: allows,
      web: async (url, init) =>
        url.includes("oauth-authorization-server")
          ? Response.json({
              issuer: CORE,
              authorization_endpoint: `${CORE}/oauth/authorize`,
              token_endpoint: `${CORE}/oauth/token`,
              revocation_endpoint: `${CORE}/oauth/revoke`,
              [field]: elsewhere,
            })
          : await toCore(url, init),
    });

    expect(login.exit).toBe(1);
    expect(calls).toEqual([]);
  });

  it.each(["0", "901", "soon"])("refuses to wait %s seconds", async (wait) => {
    const login = await asym(await newHome(), `${LOGIN} --wait ${wait}`);

    expect(login.exit).toBe(2);
  });

  it("ends the connection at Core before it forgets it", async () => {
    const home = await newHome();
    await asym(home, LOGIN, { person: allows });
    calls.splice(0);
    replies.set("end_agent_connection_by_token", new Error("no answer"));

    const failed = await asym(home, "auth logout --json");
    expect(failed.exit).toBe(40);
    await expect(savedIn(home)).resolves.toEqual([`${HOST}.json`, LOCK]);

    replies.set("end_agent_connection_by_token", issued(1));
    openCore();
    const logout = await asym(home, "auth logout --json");

    expect(logout.exit).toBe(0);
    expect(JSON.parse(logout.out)).toEqual({ address: HOST, connected: false });
    expect(calls).toEqual(["end_agent_connection_by_token"]);
    await expect(savedIn(home)).resolves.toEqual([LOCK]);

    const after = await asym(home, "auth logout");
    expect(after.exit).toBe(10);
  });
});
