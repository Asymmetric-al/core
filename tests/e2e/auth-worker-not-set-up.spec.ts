import { expect, test } from "@playwright/test";

import { readAuthMailEnv, warmUpRoutes } from "./helpers/auth-mail";
import {
  createPerson,
  DEMO,
  deletePerson,
  signIn,
} from "./helpers/request-scope-reads";
import type { Person } from "./helpers/request-scope-reads";

const env = readAuthMailEnv();

const SENTENCE =
  "Your sign-in isn’t connected to a worker record in this organization yet. An administrator here can connect it by inviting you to your record.";

const PAGES = [
  ["home", ""],
  ["analytics", "/analytics"],
  ["partners", "/donors"],
  ["tasks", "/tasks"],
  ["updates", "/feed"],
  ["giving page", "/profile"],
] as const;

let person: Person | null = null;

function requirePerson(): Person {
  if (!person) {
    throw new Error("Expected missionary fixture person");
  }

  return person;
}

function onMissionaryProject() {
  return test.info().project.name === "auth-mail-missionary";
}

test.beforeAll(async () => {
  const { project } = test.info();

  if (!env?.dbUrl || !onMissionaryProject() || !project.use.baseURL) {
    return;
  }

  person = await createPerson(env, "notsetup", [
    { role: "missionary", tenantId: DEMO },
  ]);
  await warmUpRoutes(project.use.baseURL, [
    "/login",
    ...PAGES.map(([, path]) => `/${DEMO}${path}`),
  ]);
});

test.afterAll(async () => {
  if (!env?.dbUrl || !person) {
    return;
  }

  await deletePerson(env, person);
});

test.describe("a missionary with no worker record here meets one plain state on every workspace page (AL-2678, WP5 rest part C)", () => {
  test.beforeEach(() => {
    test.skip(!onMissionaryProject(), "The missionary workspace only.");
    test.skip(!env?.dbUrl, "Needs the local stack's database.");
  });

  test("home, analytics, partners, tasks, updates and the giving page each say the sign-in is not connected, and none shows an empty list", async ({
    page,
  }) => {
    const activePerson = requirePerson();
    await signIn(page, activePerson.email, activePerson.password);

    for (const [name, path] of PAGES) {
      await page.goto(`/${DEMO}${path}`);
      const state = page.getByTestId("worker-record-not-set-up");
      await expect(state, name).toBeVisible({ timeout: 120_000 });
      await expect(state, name).toHaveText(SENTENCE);
      await expect(page.getByText("No tasks yet"), name).toHaveCount(0);
      await expect(
        page.getByRole("button", { name: "Try again" }),
        name,
      ).toHaveCount(0);
    }
  });
});
