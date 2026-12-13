import { connection } from "next/server";
import { Suspense } from "react";

import { Console } from "../components/console";
import { consoleScope } from "../lib/contracts";
import { factoryFixtureLabel } from "../server/factory-config";
import { configuration } from "../server/security";

async function ScopedConsole() {
  await connection();
  const config = configuration();

  const identity = {
    instance: config.storeId,
    operator: config.owner,
    codebase: config.codebaseId,
  };

  const scope = consoleScope(identity);

  return (
    <Console
      key={scope}
      scope={scope}
      identity={identity}
      fixtureLabel={factoryFixtureLabel()}
    />
  );
}

export default function Page() {
  return (
    <Suspense
      fallback={<p role="status">Loading the private owner Console…</p>}
    >
      <ScopedConsole />
    </Suspense>
  );
}
