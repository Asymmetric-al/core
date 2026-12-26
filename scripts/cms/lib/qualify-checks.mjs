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

export function judgePoolingProbe(probe) {
  return Boolean(
    probe &&
    probe.sharedServer === true &&
    Array.isArray(probe.errors) &&
    probe.errors.length === 0 &&
    Array.isArray(probe.pages) &&
    probe.pages.length > 0 &&
    probe.pages.every(
      (page) => page.stored === page.written && page.versions === 2,
    ),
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
