export type FixtureContract = {
  readonly flag: string;
  readonly promises: string;
};

export const DEMO_AUTH_CONTRACT: FixtureContract = {
  flag: "CI",
  promises:
    "demo auth that answers POST /api/auth/demo-account and installs demo sessions",
};

export const CMS_FIXTURE_CONTRACT: FixtureContract = {
  flag: "ASYM_E2E_REQUIRE_CMS_FIXTURES",
  promises:
    "a reachable, migrated Payload database seeded with the CMS fixtures and their Web Studio proof user",
};

type SetupSkipper = { skip: (condition: boolean, description: string) => void };

type SetupEnv = Readonly<Record<string, string | undefined>>;

export function fixturePromised(contract: FixtureContract, env: SetupEnv) {
  return Boolean(env[contract.flag]);
}

export function requireSetupUnder(
  contract: FixtureContract,
  test: SetupSkipper,
  env: SetupEnv,
) {
  return (reason: string): void => {
    if (fixturePromised(contract, env)) {
      throw new Error(
        `Required E2E setup unavailable: ${reason} This run sets ${contract.flag}, which promises ${contract.promises}, so the missing setup fails the test instead of skipping it.`,
      );
    }

    test.skip(true, reason);
  };
}
