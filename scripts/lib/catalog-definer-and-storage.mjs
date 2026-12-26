export const COMMAND_PREAMBLES = Object.freeze({
  tenant_guard: "tenant_guard.begin_human_command(",
  platform: "platform.require_operator(",
});

export const DEFINER_CALLER_CHECK_EXCEPTIONS_PATH =
  "docs/security/definer-caller-check-exceptions.json";

export const APPROVED_CALLER_RESOLUTION_HELPERS = Object.freeze([
  ...Object.values(COMMAND_PREAMBLES).map((callPrefix) =>
    callPrefix.replace(/\($/, ""),
  ),
  "tenant_guard.begin_eve_operator_command",
  "tenant_guard.begin_donor_stop_command",
  "tenant_guard.caller_id",
  "auth.uid",
  "authz.request_assignment",
  "authz.current_tenant_id",
  "authz.caller_assignment",
  "private.require_caller_donor_scope",
  "private.require_caller_missionary_worker",
  "private.require_caller_staff_scope",
  "private.crm_table_preference_actor",
  "private.care_image_access",
]);

const APPROVED_HELPER_SET = new Set(APPROVED_CALLER_RESOLUTION_HELPERS);
const REQUEST_POLICY_ROLES = new Set(["anon", "authenticated", "public"]);

const BUCKET_SINGLE_RE = /^bucket_id = '(?:[^']|'')+'(?:::text)?$/;

const BUCKET_ARRAY_RE =
  /^bucket_id = ANY \(ARRAY\['(?:[^']|'')+'(?:::text)?(?:, '(?:[^']|'')+'(?:::text)?)*\]\)$/;

const TENANT_SEGMENT_RE =
  /^\(string_to_array\(name, '\/'::text\)\)\[[1-9]\d*\] IN \( ?SELECT \(([a-z_][a-z0-9_]*)\.([a-z_][a-z0-9_]*)\)::text(?: AS [a-z_][a-z0-9_]*)? FROM authz\.caller_tenant_ids\(\) \1\(\2\)\)$/;

const IDENT_START = /[A-Za-z_]/;
const IDENT_CHAR = /[A-Za-z0-9_$]/;

export function closingParenthesis(sqlWithBlankLiterals, open) {
  let depth = 0;

  for (let i = open; i < sqlWithBlankLiterals.length; i += 1) {
    const ch = sqlWithBlankLiterals[i];

    if (ch === '"') {
      i = sqlWithBlankLiterals.indexOf('"', i + 1);

      while (i >= 0 && sqlWithBlankLiterals[i + 1] === '"') {
        i = sqlWithBlankLiterals.indexOf('"', i + 2);
      }

      if (i < 0) {
        return -1;
      }
    } else if (ch === "(") {
      depth += 1;
    } else if (ch === ")" && --depth === 0) {
      return i;
    }
  }

  return -1;
}

function tokenizeSqlCalls(text) {
  const tokens = [];
  let i = 0;

  while (i < text.length) {
    const ch = text[i];

    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }

    if (ch === "'") {
      let j = i + 1;

      while (j < text.length) {
        if (text[j] === "'" && text[j + 1] === "'") {
          j += 2;
        } else if (text[j] === "'") {
          break;
        } else {
          j += 1;
        }
      }

      tokens.push({ kind: "other" });
      i = j + 1;
      continue;
    }

    if (ch === '"') {
      let j = i + 1;
      let value = "";

      while (j < text.length) {
        if (text[j] === '"' && text[j + 1] === '"') {
          value += '"';
          j += 2;
        } else if (text[j] === '"') {
          break;
        } else {
          value += text[j];
          j += 1;
        }
      }

      tokens.push({ kind: "ident", value });
      i = j + 1;
      continue;
    }

    if (IDENT_START.test(ch)) {
      let j = i + 1;

      while (j < text.length && IDENT_CHAR.test(text[j])) {
        j += 1;
      }

      tokens.push({ kind: "ident", value: text.slice(i, j).toLowerCase() });
      i = j;
      continue;
    }

    if (ch === ".") {
      tokens.push({ kind: "dot" });
      i += 1;
      continue;
    }

    if (ch === "(") {
      tokens.push({ kind: "lparen", index: i });
      i += 1;
      continue;
    }

    tokens.push({ kind: "other" });
    i += 1;
  }

  return tokens;
}

export function callsApprovedCallerHelper(body, stripCommentsFn) {
  const text = stripCommentsFn(String(body ?? ""), { blankStrings: true });
  const tokens = tokenizeSqlCalls(text);

  for (let i = 0; i + 3 < tokens.length; i += 1) {
    if (
      tokens[i].kind === "ident" &&
      tokens[i + 1].kind === "dot" &&
      tokens[i + 2].kind === "ident" &&
      tokens[i + 3].kind === "lparen" &&
      tokens[i - 1]?.kind !== "dot"
    ) {
      const target = `${tokens[i].value}.${tokens[i + 2].value}`;

      if (
        APPROVED_HELPER_SET.has(target) &&
        closingParenthesis(text, tokens[i + 3].index) >= 0
      ) {
        return true;
      }
    }
  }

  return false;
}

export function isRequestCallableDefiner(row) {
  if (!row || row.definer === false) {
    return false;
  }

  const anonCanCall =
    Boolean(row.anon_schema_usage) &&
    (Boolean(row.anon_execute) || Boolean(row.public_execute));

  const authCanCall =
    Boolean(row.authenticated_schema_usage) &&
    (Boolean(row.authenticated_execute) || Boolean(row.public_execute));

  return anonCanCall || authCanCall;
}

function parseDefinerCallerExceptions(raw) {
  const listed = new Map();
  const failures = [];

  const fail = (fn, detail) =>
    failures.push({
      code: "DEFINER_CALLER_EXCEPTION_INVALID",
      function: fn,
      detail,
    });

  if (raw instanceof Error) {
    fail(DEFINER_CALLER_CHECK_EXCEPTIONS_PATH, raw.message);

    return { listed, failures };
  }

  if (
    !raw ||
    typeof raw !== "object" ||
    typeof raw.description !== "string" ||
    raw.description.trim() === "" ||
    !raw.reasons ||
    typeof raw.reasons !== "object" ||
    Array.isArray(raw.reasons) ||
    !Array.isArray(raw.entries)
  ) {
    fail(
      DEFINER_CALLER_CHECK_EXCEPTIONS_PATH,
      `${DEFINER_CALLER_CHECK_EXCEPTIONS_PATH} must define a non-empty description, reasons map, and entries array`,
    );

    return { listed, failures };
  }

  const reasons = raw.reasons;
  const usedGroups = new Set();

  for (const [group, text] of Object.entries(reasons)) {
    if (typeof text !== "string" || text.trim() === "") {
      fail(
        DEFINER_CALLER_CHECK_EXCEPTIONS_PATH,
        `reason group "${group}" in ${DEFINER_CALLER_CHECK_EXCEPTIONS_PATH} must be a non-empty string`,
      );
    }
  }

  for (const entry of raw.entries) {
    const fn = typeof entry?.function === "string" ? entry.function.trim() : "";
    const group = typeof entry?.group === "string" ? entry.group.trim() : "";
    const reason = typeof entry?.reason === "string" ? entry.reason.trim() : "";

    if (!fn || !group || !reason) {
      fail(
        fn || DEFINER_CALLER_CHECK_EXCEPTIONS_PATH,
        `every entry in ${DEFINER_CALLER_CHECK_EXCEPTIONS_PATH} must carry non-empty function, group, and reason strings`,
      );
      continue;
    }

    if (!Object.hasOwn(reasons, group)) {
      fail(
        fn,
        `unknown reason group "${group}" in ${DEFINER_CALLER_CHECK_EXCEPTIONS_PATH}`,
      );
      continue;
    }

    if (listed.has(fn)) {
      fail(
        fn,
        `duplicate exception entry in ${DEFINER_CALLER_CHECK_EXCEPTIONS_PATH}`,
      );
      continue;
    }

    usedGroups.add(group);
    listed.set(fn, { function: fn, group, reason });
  }

  for (const group of Object.keys(reasons)) {
    if (!usedGroups.has(group)) {
      fail(
        DEFINER_CALLER_CHECK_EXCEPTIONS_PATH,
        `reason group "${group}" in ${DEFINER_CALLER_CHECK_EXCEPTIONS_PATH} is not used by any entry`,
      );
    }
  }

  return { listed, failures };
}

export function evaluateDefinerCallerChecks(
  definers,
  exceptions,
  stripCommentsFn,
) {
  const { listed, failures } = parseDefinerCallerExceptions(exceptions);
  const judged = (definers ?? []).filter(isRequestCallableDefiner);
  const judgedByFn = new Map(judged.map((row) => [row.function, row]));

  for (const row of judged) {
    const resolvesCaller = callsApprovedCallerHelper(row.body, stripCommentsFn);

    if (resolvesCaller) {
      if (listed.has(row.function)) {
        failures.push({
          code: "DEFINER_CALLER_EXCEPTION_STALE",
          function: row.function,
          detail: `${row.function} calls an approved caller-resolution helper; remove it from ${DEFINER_CALLER_CHECK_EXCEPTIONS_PATH}`,
        });
      }

      continue;
    }

    if (!listed.has(row.function)) {
      failures.push({
        code: "DEFINER_CALLER_CHECK_MISSING",
        function: row.function,
        detail: `${row.function} is a request-callable SECURITY DEFINER function whose body calls no approved caller-resolution helper and is not listed in ${DEFINER_CALLER_CHECK_EXCEPTIONS_PATH}`,
      });
    }
  }

  for (const fn of listed.keys()) {
    if (!judgedByFn.has(fn)) {
      failures.push({
        code: "DEFINER_CALLER_EXCEPTION_STALE",
        function: fn,
        detail: `${fn} is no longer a request-callable SECURITY DEFINER function in a request-USAGE schema; remove it from ${DEFINER_CALLER_CHECK_EXCEPTIONS_PATH}`,
      });
    }
  }

  return failures;
}

export function definerCallerCheckCounts(
  definers,
  exceptions,
  stripCommentsFn,
) {
  const { listed } = parseDefinerCallerExceptions(exceptions);
  const judged = (definers ?? []).filter(isRequestCallableDefiner);
  let passing = 0;
  let excepted = 0;

  for (const row of judged) {
    if (callsApprovedCallerHelper(row.body, stripCommentsFn)) {
      passing += 1;
    } else if (listed.has(row.function)) {
      excepted += 1;
    }
  }

  return { judged: judged.length, passing, excepted };
}

function normalizeWhitespace(text) {
  let out = "";
  let inQuote = false;
  let pendingSpace = false;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];

    if (inQuote) {
      out += ch;

      if (ch === "'") {
        if (text[i + 1] === "'") {
          out += "'";
          i += 1;
        } else {
          inQuote = false;
        }
      }

      continue;
    }

    if (ch === "'") {
      if (pendingSpace && out.length > 0) {
        out += " ";
      }

      pendingSpace = false;
      inQuote = true;
      out += ch;
      continue;
    }

    if (/\s/.test(ch)) {
      pendingSpace = true;
      continue;
    }

    if (pendingSpace && out.length > 0) {
      out += " ";
    }

    pendingSpace = false;
    out += ch;
  }

  return out;
}

export function storagePolicyExpressionScoped(
  expr,
  { stripParens, splitTopLevel },
) {
  const stripped = stripParens(String(expr ?? ""));
  const normalized = normalizeWhitespace(stripped);

  if (BUCKET_SINGLE_RE.test(normalized) || BUCKET_ARRAY_RE.test(normalized)) {
    return { ok: false, hasBucket: true, hasTenantSegment: false };
  }

  if (TENANT_SEGMENT_RE.test(normalized)) {
    return { ok: false, hasBucket: false, hasTenantSegment: true };
  }

  const ors = splitTopLevel(stripped, "OR");

  if (ors.length > 1) {
    const branches = ors.map((branch) =>
      storagePolicyExpressionScoped(branch, { stripParens, splitTopLevel }),
    );

    return {
      ok: branches.every((branch) => branch.ok),
      hasBucket: branches.every((branch) => branch.hasBucket),
      hasTenantSegment: branches.every((branch) => branch.hasTenantSegment),
    };
  }

  const ands = splitTopLevel(stripped, "AND");

  if (ands.length > 1) {
    const parts = ands.map((part) =>
      storagePolicyExpressionScoped(part, { stripParens, splitTopLevel }),
    );

    const hasBucket = parts.some((part) => part.hasBucket);
    const hasTenantSegment = parts.some((part) => part.hasTenantSegment);

    return {
      ok: hasBucket && hasTenantSegment,
      hasBucket,
      hasTenantSegment,
    };
  }

  return { ok: false, hasBucket: false, hasTenantSegment: false };
}

export function isJudgedStoragePolicy(policy) {
  if (policy?.schema !== "storage" || policy?.table !== "objects") {
    return false;
  }

  if (typeof policy.reaches_request_role === "boolean") {
    return policy.reaches_request_role;
  }

  return (
    Array.isArray(policy.roles) &&
    policy.roles.some((role) =>
      REQUEST_POLICY_ROLES.has(String(role).toLowerCase()),
    )
  );
}

export function countJudgedStoragePolicies(everyPolicy) {
  return {
    judged: (everyPolicy ?? []).filter(isJudgedStoragePolicy).length,
  };
}

function missingStorageScope(missingBucket, missingTenant) {
  if (missingBucket && missingTenant) {
    return "a named bucket_id literal and a path-segment binding to authz.caller_tenant_ids()";
  }

  return missingBucket
    ? "a named bucket_id literal"
    : "a path-segment binding to authz.caller_tenant_ids()";
}

export function evaluateStoragePolicies(
  everyPolicy,
  { effectivePredicates, stripParens, splitTopLevel },
) {
  const failures = [];

  for (const policy of (everyPolicy ?? []).filter(isJudgedStoragePolicy)) {
    const evaluations = effectivePredicates(policy).map((predicate) =>
      storagePolicyExpressionScoped(predicate, { stripParens, splitTopLevel }),
    );

    if (evaluations.every((evaluation) => evaluation.ok)) {
      continue;
    }

    const missingBucket = evaluations.some((e) => !e.hasBucket);
    const missingTenant = evaluations.some((e) => !e.hasTenantSegment);

    const missingText = missingStorageScope(missingBucket, missingTenant);

    failures.push({
      code: "STORAGE_POLICY_UNSCOPED",
      table: "storage.objects",
      detail: `policy "${policy.policy}" (${policy.cmd}) on storage.objects reaches a request role without ${missingText}`,
    });
  }

  return failures;
}
