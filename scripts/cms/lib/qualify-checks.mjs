const LOOPBACK_NAMES = /^(localhost|127(\.\d{1,3}){3}|\[::1\])$/;

function serverOf(address) {
  try {
    const url = new URL(address);
    const host = url.hostname.toLowerCase();
    const name = LOOPBACK_NAMES.test(host) ? "loopback" : host;

    return `${name}:${url.port || "5432"}`;
  } catch {
    return null;
  }
}

export function poolingPlan({ poolerUrl, directUrl }) {
  const pooler = typeof poolerUrl === "string" ? poolerUrl.trim() : "";

  if (!pooler) {
    return {
      kind: "skipped",
      reason:
        "no pooler address (PAYLOAD_QUALIFICATION_POOLER_URL): the run is on direct Postgres",
    };
  }

  const server = serverOf(pooler);

  if (!server) {
    return { kind: "skipped", reason: "the pooler address does not parse" };
  }

  if (server === serverOf(directUrl)) {
    return {
      kind: "skipped",
      reason:
        "the pooler address names the direct server: the pooler was not tested",
    };
  }

  return { kind: "run", url: pooler };
}

function keptAutosave(page, written) {
  return (
    typeof written === "string" &&
    page.stored === written &&
    page.versions === 2 &&
    page.latest === 1 &&
    page.autosave === true
  );
}

export function judgePoolingProbe(probe) {
  const { pages, race } = probe ?? {};
  const answers = race?.answers;
  const winner = answers?.find(({ status }) => status === 200);

  return Boolean(
    probe?.sharedServer === true &&
    Array.isArray(pages) &&
    pages.length === 8 &&
    new Set(pages.map(({ id }) => id)).size === 8 &&
    pages.every(
      (page) => page.status === 200 && keptAutosave(page, page.written),
    ) &&
    race?.contended === true &&
    answers?.length === 2 &&
    answers.every(({ id }) => id === race.id) &&
    answers[0].written !== answers[1].written &&
    winner &&
    answers.some(
      ({ status, code }) => status === 409 && code === "stale_document",
    ) &&
    keptAutosave(race, winner.written),
  );
}

export function judgeSuppliedMediaIds(proof) {
  return Boolean(
    proof &&
    proof.servicePortKept === true &&
    proof.restCreateStatus === 403 &&
    proof.actorCreateRefused === true &&
    proof.pageCreateDiscardedId === true,
  );
}

export function cmsNameCollisions(objects) {
  const names = new Set(
    objects.filter(({ schema }) => schema === "cms").map(({ name }) => name),
  );

  return objects.filter(
    ({ schema, name }) => schema !== "cms" && names.has(name),
  );
}

export function judgeLedgerKey(ledger) {
  return Boolean(
    ledger && ledger.idType === "uuid" && ledger.sequence === null,
  );
}

export function summarizeQualification(results, { allowSkips = true } = {}) {
  const passed = results.filter((result) => result.outcome === "PASS").length;
  const failed = results.filter((result) => result.outcome === "FAIL").length;

  const skipped = results.filter(
    (result) => result.outcome === "SKIPPED",
  ).length;

  return {
    passed,
    failed,
    skipped,
    exitCode:
      failed === 0 && passed > 0 && (allowSkips || skipped === 0) ? 0 : 1,
  };
}
