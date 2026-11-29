import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

// Bash fixtures require Linux process and path semantics.
const describeLinux = describe.skipIf(process.platform !== "linux");

const TIMEOUT_FLAG = "timeout --kill-after=10s";
const POSITIVE_INSTALL_TIMEOUT_PATTERN =
  '[[ "$APT_GET_INSTALL_TIMEOUT_SECONDS" =~ ^[1-9][0-9]*$ ]]';
const POSITIVE_UPDATE_TIMEOUT_PATTERN =
  '[[ "$APT_GET_TIMEOUT_SECONDS" =~ ^[1-9][0-9]*$ ]]';

function readScript(relativePath: string): string {
  return readFileSync(relativePath, "utf8");
}

const fixtureRoots: string[] = [];
const aptScripts = [
  "prepare-apt.sh",
  "install-canvas-deps.sh",
  "install-postgresql-client.sh",
] as const;
type AptScript = (typeof aptScripts)[number];

afterEach(() => {
  for (const root of fixtureRoots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

// Exercise the unmodified Bash entrypoints. Only privilege escalation, package
// management, GNU timeout and elapsed time are faked at their process boundaries.
// APT_ETC_DIR selects fixture files; production defaults remain /etc/apt.
// These guards are defense in depth, not a substitute for execution isolation.
function aptFixture(files: Record<string, string> = {}) {
  const root = mkdtempSync(path.resolve(".apt-fixture-"));
  fixtureRoots.push(root);
  const aptDir = path.join(root, "etc", "apt");
  const binDir = path.join(root, "bin");
  const stateDir = path.join(root, "state");
  for (const directory of [
    binDir,
    stateDir,
    path.join(aptDir, "sources.list.d"),
    path.join(aptDir, "apt.conf.d"),
    path.join(root, "scripts", "github"),
  ]) {
    mkdirSync(directory, { recursive: true });
  }
  for (const script of aptScripts) {
    writeFileSync(
      path.join(root, "scripts", "github", script),
      readScript(`scripts/github/${script}`),
    );
  }
  for (const [file, contents] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(aptDir, file)), { recursive: true });
    writeFileSync(path.join(aptDir, file), contents);
  }
  const fakes: Record<string, string> = {
    sudo: `for argument in "$@"; do
  case "$argument" in
    /*) case "$argument" in "$FIXTURE_ROOT"/*) ;; *) echo "refusing host path: $argument" >&2; exit 97 ;; esac ;;
  esac
done
exec "$@"`,
    timeout: `printf 'timeout %s\\n' "$*" >> "$FIXTURE_STATE/calls"
if [ "$#" -lt 3 ] || [ "$1" != "--kill-after=10s" ]; then exit 96; fi
bound_seconds="\${2%s}"
shift 2
set +e
"$@"
cmd_status=$?
set -e
if [ -f "$FIXTURE_STATE/timeout-advances" ]; then
  t_count=0
  if [ -f "$FIXTURE_STATE/timeout-count" ]; then read -r t_count < "$FIXTURE_STATE/timeout-count"; fi
  t_count=$((t_count + 1))
  printf '%s\\n' "$t_count" > "$FIXTURE_STATE/timeout-count"
  advance=$(sed -n "\${t_count}p" "$FIXTURE_STATE/timeout-advances")
  if [ "$advance" = "auto" ]; then
    if [ "$cmd_status" -eq 124 ]; then
      advance="$bound_seconds"
    else
      advance=5
    fi
  fi
  if [ -n "$advance" ] && [ -f "$FIXTURE_STATE/clock" ]; then
    IFS='. ' read -r now_sec _ < "$FIXTURE_STATE/clock"
    printf '%s.00 0.00\\n' "$((now_sec + advance))" > "$FIXTURE_STATE/clock"
  fi
fi
exit "$cmd_status"`,
    date: `if [ "$#" -eq 1 ] && [ "$1" = "+%s" ] && [ -f "$FIXTURE_STATE/date-epochs" ]; then
  d_count=0
  if [ -f "$FIXTURE_STATE/date-count" ]; then read -r d_count < "$FIXTURE_STATE/date-count"; fi
  d_count=$((d_count + 1))
  printf '%s\\n' "$d_count" > "$FIXTURE_STATE/date-count"
  epoch=$(sed -n "\${d_count}p" "$FIXTURE_STATE/date-epochs")
  if [ -z "$epoch" ]; then epoch=$(tail -n 1 "$FIXTURE_STATE/date-epochs"); fi
  printf '%s\\n' "$epoch"
  exit 0
fi
exec /usr/bin/date "$@"`,
    "apt-get": `printf 'apt-get %s\\n' "$*" >> "$FIXTURE_STATE/calls"
case "$1" in update|install) operation="$1" ;; *) exit 95 ;; esac
if [ "$operation" = "install" ]; then
  case " $* " in
    *" -f "*|*" --fix-broken "*)
      if [ -f "$FIXTURE_STATE/dpkg-interrupted" ]; then
        printf "E: dpkg was interrupted, you must manually run 'sudo dpkg --configure -a' to correct the problem.\\n" >&2
        exit 100
      fi
      fix_status=0
      if [ -f "$FIXTURE_STATE/apt-fix-broken-status" ]; then read -r fix_status < "$FIXTURE_STATE/apt-fix-broken-status"; fi
      exit "\${fix_status:-0}"
      ;;
  esac
fi
counter="$FIXTURE_STATE/$operation-count"
count=0
if [ -f "$counter" ]; then read -r count < "$counter"; fi
count=$((count + 1))
printf '%s\\n' "$count" > "$counter"
status=$(sed -n "\${count}p" "$FIXTURE_STATE/$operation-statuses")
if [ "$operation" = "install" ]; then
  if [ -f "$FIXTURE_STATE/dpkg-interrupted" ]; then
    printf "E: dpkg was interrupted, you must manually run 'sudo dpkg --configure -a' to correct the problem.\\n" >&2
    exit 100
  fi
  if [ "$count" -eq 1 ] && [ -f "$FIXTURE_STATE/interrupt-dpkg-on-first-install" ]; then
    printf '1\\n' > "$FIXTURE_STATE/dpkg-interrupted"
    if [ -f "$FIXTURE_STATE/unpack-failure-output" ]; then
      printf 'Unpacking fixture-package (1.0) ...\\n'
      printf 'dpkg: error processing archive fixture.deb (--unpack)\\n' >&2
    fi
  fi
fi
if [ "$operation" = "update" ] && [ -f "$FIXTURE_STATE/unattributable-error" ]; then
  printf 'E: Could not get lock /var/lib/apt/lists/lock. It is held by process 42\\n' >&2
  exit "\${status:-100}"
fi
if [ -f "$FIXTURE_STATE/unreachable-hosts" ]; then
  source_files=()
  for source_file in "$APT_ETC_DIR/sources.list" "$APT_ETC_DIR"/sources.list.d/*.list "$APT_ETC_DIR"/sources.list.d/*.sources; do
    if [ -f "$source_file" ]; then
      source_files+=("$source_file")
    fi
  done
  active_uris=""
  if [ "\${#source_files[@]}" -gt 0 ]; then
    active_uris=$(awk '
    function flush_stanza(i) {
      if (stanza_enabled && stanza_uri_count > 0) {
        for (i = 1; i <= stanza_uri_count; i++) print stanza_uris[i]
      }
      stanza_enabled = 1
      stanza_uri_count = 0
      in_uris = 0
    }
    function emit(tok) {
      if (tok ~ /^https?:\\/\\// || tok ~ /^mirror\\+file:/) {
        if (fmt == "deb822") {
          stanza_uri_count++
          stanza_uris[stanza_uri_count] = tok
        } else {
          print tok
        }
      }
    }
    function scan_tokens(val, all, tok) {
      while (match(val, /^[[:space:]]*[^[:space:]]+/)) {
        tok = substr(val, 1, RLENGTH)
        val = substr(val, RLENGTH + 1)
        sub(/^[[:space:]]*/, "", tok)
        if (tok ~ /^#/) return
        emit(tok)
        if (!all) return
      }
    }
    FNR == 1 {
      if (NR > 1 && fmt == "deb822") flush_stanza()
      fmt = "list"
      if (FILENAME ~ /\\.sources$/) fmt = "deb822"
      stanza_enabled = 1
      stanza_uri_count = 0
      in_uris = 0
    }
    {
      line = $0
      if (fmt == "deb822") {
        if (line ~ /^[[:space:]]*$/) {
          flush_stanza()
        } else if (line ~ /^[^[:space:]#][^:]*:/) {
          match(line, /^[^:]*:/)
          prefix = substr(line, 1, RLENGTH)
          key = tolower(prefix)
          rest = substr(line, RLENGTH + 1)
          in_uris = (key == "uris:")
          if (in_uris) {
            scan_tokens(rest, 1)
          } else if (key == "enabled:") {
            gsub(/^[[:space:]]+|[[:space:]]+$/, "", rest)
            if (tolower(rest) ~ /^(no|false|0)$/) stanza_enabled = 0
          }
        } else if (in_uris && line ~ /^[[:space:]]/ && line !~ /^[[:space:]]*#/) {
          scan_tokens(line, 1)
        }
      } else if (match(line, /^[[:space:]]*deb(-src)?[[:space:]]+(\\[[^]]*\\][[:space:]]+)?/)) {
        scan_tokens(substr(line, RLENGTH + 1), 0)
      }
    }
    END { if (fmt == "deb822") flush_stanza() }
  ' "\${source_files[@]}")
  fi
  resolved_uris=""
  for uri in $active_uris; do
    if [ "$uri" = "mirror+file:/etc/apt/apt-mirrors.txt" ] || [ "$uri" = "mirror+file:$APT_ETC_DIR/apt-mirrors.txt" ]; then
      if [ -f "$APT_ETC_DIR/apt-mirrors.txt" ]; then
        while IFS= read -r mirror_line; do
          mirror_token=$(printf '%s\\n' "$mirror_line" | awk '{if ($1 != "" && $1 !~ /^#/) print $1}')
          if [ -n "$mirror_token" ]; then
            resolved_uris="$resolved_uris $mirror_token"
          fi
        done < "$APT_ETC_DIR/apt-mirrors.txt"
      fi
    else
      resolved_uris="$resolved_uris $uri"
    fi
  done
  if [ "$operation" = "update" ]; then
    printf '%s\\n' "$resolved_uris" | xargs >> "$FIXTURE_STATE/update-uris"
    failed_uris=""
    ubuntu_failed=0
    ubuntu_ok=0
    for uri in $resolved_uris; do
      host=$(printf '%s' "$uri" | sed -E 's|^https?://([^/@]+@)?([^/:?#]+).*|\\2|')
      is_ubuntu_uri=0
      case "$host" in
        archive.ubuntu.com|security.ubuntu.com|azure.archive.ubuntu.com|mirror.example.org) is_ubuntu_uri=1 ;;
      esac
      if grep -Fxq "$host" "$FIXTURE_STATE/unreachable-hosts"; then
        failed_uris="$failed_uris $uri"
        if [ "$is_ubuntu_uri" -eq 1 ]; then
          ubuntu_failed=1
        fi
      else
        if [ "$is_ubuntu_uri" -eq 1 ]; then
          ubuntu_ok=1
        fi
      fi
    done
    if [ -n "$failed_uris" ]; then
      if [ "$ubuntu_failed" -eq 0 ] && [ "$ubuntu_ok" -eq 1 ]; then
        printf '%s\\n' "$resolved_uris" | xargs > "$FIXTURE_STATE/index-ready"
      else
        rm -f "$FIXTURE_STATE/index-ready"
      fi
      idx=0
      localized=0
      if [ -f "$FIXTURE_STATE/check-locale" ] && [ "\${LC_ALL:-}" != "C" ]; then
        localized=1
      fi
      for uri in $failed_uris; do
        idx=$((idx + 1))
        if [ "$localized" -eq 1 ]; then
          printf 'Erreur:%s %s resolute InRelease\\n  Connexion expiree\\n' "$idx" "$uri"
        else
          printf 'Err:%s %s resolute InRelease\\n  Could not wait for server fd - select (11: Resource temporarily unavailable)\\n' "$idx" "$uri"
        fi
      done
      strict_error=0
      if [ ! -f "$FIXTURE_STATE/force-zero-warning" ]; then
        if grep -Eq 'APT::Update::Error-Mode[[:space:]]+"any"[[:space:]]*;' "$APT_ETC_DIR"/apt.conf.d/* 2>/dev/null; then
          strict_error=1
        fi
        if [ -n "\${APT_CONFIG:-}" ] && [ -f "\${APT_CONFIG}" ] && grep -Eq 'APT::Update::Error-Mode[[:space:]]+"any"[[:space:]]*;' "\${APT_CONFIG}" 2>/dev/null; then
          strict_error=1
        fi
        case " $* " in
          *" --error-on=any "*|*" -eany "*|*" APT::Update::Error-Mode=any "*) strict_error=1 ;;
        esac
      fi
      if [ "$strict_error" -eq 1 ]; then
        for uri in $failed_uris; do
          if [ "$localized" -eq 1 ]; then
            printf 'E: Impossible de recuperer %s/dists/resolute/InRelease\\n' "\${uri%/}" >&2
          else
            printf 'E: Failed to fetch %s/dists/resolute/InRelease\\n' "\${uri%/}" >&2
          fi
        done
        if [ "$localized" -eq 1 ]; then
          printf 'E: Le telechargement de quelques fichiers d index a echoue.\\n' >&2
        else
          printf 'E: Some index files failed to download. They have been ignored, or old ones used instead.\\n' >&2
        fi
        unreachable_rc=100
        if [ -f "$FIXTURE_STATE/unreachable-exit-status" ]; then
          read -r unreachable_rc < "$FIXTURE_STATE/unreachable-exit-status"
        fi
        if [ -n "$status" ] && [ "$status" -ne 0 ]; then
          exit "$status"
        fi
        exit "$unreachable_rc"
      fi
      for uri in $failed_uris; do
        if [ "$localized" -eq 1 ]; then
          printf 'W: Impossible de recuperer %s/dists/resolute/InRelease\\n' "\${uri%/}" >&2
        else
          printf 'W: Failed to fetch %s/dists/resolute/InRelease\\n' "\${uri%/}" >&2
        fi
      done
      if [ "$localized" -eq 1 ]; then
        printf 'W: Le telechargement de quelques fichiers d index a echoue.\\n' >&2
      else
        printf 'W: Some index files failed to download. They have been ignored, or old ones used instead.\\n' >&2
      fi
      exit "\${status:-0}"
    fi
    printf '%s\\n' "$resolved_uris" | xargs > "$FIXTURE_STATE/index-ready"
    exit "\${status:-0}"
  fi
  if [ "$operation" = "install" ]; then
    if [ ! -f "$FIXTURE_STATE/index-ready" ]; then
      first_pkg=""
      for arg in "$@"; do
        case "$arg" in install|-y|-*) ;; *) first_pkg="$arg"; break ;; esac
      done
      printf 'E: Unable to locate package %s\\n' "\${first_pkg:-unknown}" >&2
      exit 100
    fi
    printf '%s\\n' "$resolved_uris" | xargs >> "$FIXTURE_STATE/install-uris"
  fi
fi
exit "\${status:-0}"`,
    dpkg: `printf 'dpkg %s\\n' "$*" >> "$FIXTURE_STATE/calls"
if [ "\${1:-}" = "--configure" ] && [ "\${2:-}" = "-a" ]; then
  repair_status=0
  if [ -f "$FIXTURE_STATE/dpkg-repair-status" ]; then read -r repair_status < "$FIXTURE_STATE/dpkg-repair-status"; fi
  if [ "\${repair_status:-0}" -eq 0 ]; then
    rm -f "$FIXTURE_STATE/dpkg-interrupted"
  fi
  exit "\${repair_status:-0}"
fi
exit 94`,
    sleep: `printf 'sleep %s\\n' "$*" >> "$FIXTURE_STATE/calls"
if [ -f "$FIXTURE_STATE/sleep-advances-clock" ] && [ -f "$FIXTURE_STATE/clock" ] && [[ "\${1:-}" =~ ^[0-9]+$ ]]; then
  IFS='. ' read -r now_sec _ < "$FIXTURE_STATE/clock"
  printf '%s.00 0.00\\n' "$((now_sec + $1))" > "$FIXTURE_STATE/clock"
fi`,
  };
  for (const [command, body] of Object.entries(fakes)) {
    const file = path.join(binDir, command);
    writeFileSync(file, `#!/usr/bin/env bash\nset -euo pipefail\n${body}\n`);
    chmodSync(file, 0o755);
  }

  return {
    exists(file: string) {
      return existsSync(path.join(aptDir, file));
    },
    read(file: string) {
      return readFileSync(path.join(aptDir, file), "utf8");
    },
    write(file: string, contents: string) {
      mkdirSync(path.dirname(path.join(aptDir, file)), { recursive: true });
      writeFileSync(path.join(aptDir, file), contents);
    },
    remove(file: string) {
      rmSync(path.join(aptDir, file), { force: true });
    },
    mkdir(dir: string) {
      mkdirSync(path.join(aptDir, dir), { recursive: true });
    },
    run({
      script = "prepare-apt.sh",
      updateStatuses = [0],
      installStatuses = [0],
      unreachableHosts,
      unreachableExitStatus,
      forceZeroWarningOnUnreachable = false,
      checkLocale = false,
      unattributableUpdateError = false,
      timeoutAdvances,
      sleepAdvancesClock = false,
      dateEpochs,
      interruptDpkgOnFirstInstall = false,
      unpackFailureOutput = false,
      dpkgRepairStatus,
      aptFixBrokenStatus,
      env = {},
    }: {
      script?: AptScript;
      updateStatuses?: number[];
      installStatuses?: number[];
      unreachableHosts?: string[];
      unreachableExitStatus?: number;
      forceZeroWarningOnUnreachable?: boolean;
      checkLocale?: boolean;
      unattributableUpdateError?: boolean;
      timeoutAdvances?: (number | "auto")[];
      sleepAdvancesClock?: boolean;
      dateEpochs?: number[];
      interruptDpkgOnFirstInstall?: boolean;
      unpackFailureOutput?: boolean;
      dpkgRepairStatus?: number;
      aptFixBrokenStatus?: number;
      env?: Record<string, string>;
    } = {}) {
      writeFileSync(path.join(stateDir, "calls"), "");
      writeFileSync(path.join(stateDir, "update-uris"), "");
      writeFileSync(path.join(stateDir, "install-uris"), "");
      writeFileSync(path.join(stateDir, "clock"), "1000.00 0.00\n");
      rmSync(path.join(stateDir, "index-ready"), { force: true });
      rmSync(path.join(stateDir, "timeout-count"), { force: true });
      rmSync(path.join(stateDir, "date-count"), { force: true });
      rmSync(path.join(stateDir, "dpkg-interrupted"), { force: true });
      if (unreachableExitStatus !== undefined) {
        writeFileSync(
          path.join(stateDir, "unreachable-exit-status"),
          `${unreachableExitStatus}\n`,
        );
      } else {
        rmSync(path.join(stateDir, "unreachable-exit-status"), { force: true });
      }
      if (interruptDpkgOnFirstInstall) {
        writeFileSync(
          path.join(stateDir, "interrupt-dpkg-on-first-install"),
          "1\n",
        );
      } else {
        rmSync(path.join(stateDir, "interrupt-dpkg-on-first-install"), {
          force: true,
        });
      }
      if (unpackFailureOutput) {
        writeFileSync(path.join(stateDir, "unpack-failure-output"), "1\n");
      } else {
        rmSync(path.join(stateDir, "unpack-failure-output"), { force: true });
      }
      if (dpkgRepairStatus !== undefined) {
        writeFileSync(
          path.join(stateDir, "dpkg-repair-status"),
          `${dpkgRepairStatus}\n`,
        );
      } else {
        rmSync(path.join(stateDir, "dpkg-repair-status"), { force: true });
      }
      if (aptFixBrokenStatus !== undefined) {
        writeFileSync(
          path.join(stateDir, "apt-fix-broken-status"),
          `${aptFixBrokenStatus}\n`,
        );
      } else {
        rmSync(path.join(stateDir, "apt-fix-broken-status"), { force: true });
      }
      if (timeoutAdvances !== undefined) {
        writeFileSync(
          path.join(stateDir, "timeout-advances"),
          `${timeoutAdvances.join("\n")}\n`,
        );
      } else {
        rmSync(path.join(stateDir, "timeout-advances"), { force: true });
      }
      if (sleepAdvancesClock) {
        writeFileSync(path.join(stateDir, "sleep-advances-clock"), "1\n");
      } else {
        rmSync(path.join(stateDir, "sleep-advances-clock"), { force: true });
      }
      if (dateEpochs !== undefined) {
        writeFileSync(
          path.join(stateDir, "date-epochs"),
          `${dateEpochs.join("\n")}\n`,
        );
      } else {
        rmSync(path.join(stateDir, "date-epochs"), { force: true });
      }
      if (unreachableHosts !== undefined) {
        writeFileSync(
          path.join(stateDir, "unreachable-hosts"),
          `${unreachableHosts.join("\n")}\n`,
        );
      } else {
        rmSync(path.join(stateDir, "unreachable-hosts"), { force: true });
      }
      if (forceZeroWarningOnUnreachable) {
        writeFileSync(path.join(stateDir, "force-zero-warning"), "1\n");
      } else {
        rmSync(path.join(stateDir, "force-zero-warning"), { force: true });
      }
      if (checkLocale) {
        writeFileSync(path.join(stateDir, "check-locale"), "1\n");
      } else {
        rmSync(path.join(stateDir, "check-locale"), { force: true });
      }
      if (unattributableUpdateError) {
        writeFileSync(path.join(stateDir, "unattributable-error"), "1\n");
      } else {
        rmSync(path.join(stateDir, "unattributable-error"), { force: true });
      }
      for (const [operation, statuses] of [
        ["update", updateStatuses],
        ["install", installStatuses],
      ] as const) {
        writeFileSync(
          path.join(stateDir, `${operation}-statuses`),
          `${statuses.join("\n")}\n`,
        );
        rmSync(path.join(stateDir, `${operation}-count`), { force: true });
      }
      const result = spawnSync("bash", [`scripts/github/${script}`], {
        cwd: root,
        encoding: "utf8",
        timeout: 10_000,
        env: {
          PATH: `${binDir}:/usr/bin:/bin`,
          HOME: root,
          TMPDIR: root,
          LANG: "C",
          FIXTURE_ROOT: root,
          FIXTURE_STATE: stateDir,
          APT_ETC_DIR: aptDir,
          APT_MONOTONIC_CLOCK_FILE: path.join(stateDir, "clock"),
          ...env,
        },
      });
      const finalClock = Number.parseInt(
        readFileSync(path.join(stateDir, "clock"), "utf8").split(/[.\s]/)[0] ??
          "1000",
        10,
      );
      return {
        status: result.status,
        stderr: result.stderr,
        stdout: result.stdout,
        error: result.error,
        elapsedSeconds: finalClock - 1000,
        calls: readFileSync(path.join(stateDir, "calls"), "utf8")
          .split("\n")
          .filter(Boolean),
        updateUris: readFileSync(path.join(stateDir, "update-uris"), "utf8")
          .split("\n")
          .filter(Boolean),
        installUris: readFileSync(path.join(stateDir, "install-uris"), "utf8")
          .split("\n")
          .filter(Boolean),
      };
    },
  };
}

function jobBlock(workflow: string, jobId: string): string {
  const jobsStart = workflow.indexOf("jobs:\n");
  expect(jobsStart).toBeGreaterThanOrEqual(0);

  const jobsYaml = workflow.slice(jobsStart);
  const headers = [...jobsYaml.matchAll(/^  ([a-z0-9][a-z0-9-]*):/gm)];
  const index = headers.findIndex((match) => match[1] === jobId);
  expect(index).toBeGreaterThanOrEqual(0);

  const blockStart = headers[index].index!;
  const blockEnd =
    index + 1 < headers.length ? headers[index + 1].index! : jobsYaml.length;

  return jobsYaml.slice(blockStart, blockEnd);
}

function expectJobLevelTimeout(block: string, jobId: string, minutes: number) {
  expect(block).toMatch(
    new RegExp(`^  ${jobId}:\\n(?:  .*\\n)*    timeout-minutes: ${minutes}\\n`),
  );
}

function expectTimeoutWrappedInstall(script: string) {
  expect(script).toMatch(
    /sudo timeout --kill-after=10s "\$\{attempt_timeout\}s" \\\n\s+apt-get install -y/,
  );
  expect(script).toMatch(
    /if ! bounded_apt_install; then\n(?:.*\n)*?  bash scripts\/github\/prepare-apt\.sh\n(?:.*\n)*?  if ! bounded_apt_install; then/,
  );
}

function expectPositiveInstallTimeoutValidatedBeforeRetry(script: string) {
  const defaultIndex = script.indexOf(
    'APT_GET_INSTALL_TIMEOUT_SECONDS="${APT_GET_INSTALL_TIMEOUT_SECONDS:-240}"',
  );
  const validationIndex = script.indexOf(POSITIVE_INSTALL_TIMEOUT_PATTERN);
  const retryIndex = script.indexOf("if ! bounded_apt_install; then");

  expect(defaultIndex).toBeGreaterThanOrEqual(0);
  expect(validationIndex).toBeGreaterThan(defaultIndex);
  expect(retryIndex).toBeGreaterThan(validationIndex);
  expect(script).toContain("must be a positive integer");
}

function expectPositiveUpdateTimeoutValidatedBeforeRetry(script: string) {
  const defaultIndex = script.indexOf(
    'APT_GET_TIMEOUT_SECONDS="${APT_GET_TIMEOUT_SECONDS:-180}"',
  );
  const validationIndex = script.indexOf(POSITIVE_UPDATE_TIMEOUT_PATTERN);
  const retryIndex = script.indexOf("if ! bounded_apt_get update; then");

  expect(defaultIndex).toBeGreaterThanOrEqual(0);
  expect(validationIndex).toBeGreaterThan(defaultIndex);
  expect(retryIndex).toBeGreaterThan(validationIndex);
  expect(script).toContain(
    "APT_GET_TIMEOUT_SECONDS must be a positive integer",
  );
}

describe("github apt install scripts bound hung metadata fetches", () => {
  it("wraps apt-get update with GNU timeout and retries once", () => {
    const prepare = readScript("scripts/github/prepare-apt.sh");

    expect(prepare).toContain(TIMEOUT_FLAG);
    expect(prepare).toContain('apt-get "$@"');
    expect(prepare).toContain("bounded_apt_get update");
    expect(prepare).toContain("retrying once");
    expect(prepare).toContain("APT_GET_TIMEOUT_SECONDS");
  });

  it("wraps canvas and postgres client installs with a bounded GNU timeout and retries once after refreshing the index", () => {
    const canvas = readScript("scripts/github/install-canvas-deps.sh");
    const postgres = readScript("scripts/github/install-postgresql-client.sh");

    expectTimeoutWrappedInstall(canvas);
    expectTimeoutWrappedInstall(postgres);
    expect(canvas).toContain("APT_GET_INSTALL_TIMEOUT_SECONDS");
    expect(canvas).toContain(":-240");
    expect(canvas).toContain("APT_STEP_TIMEOUT_SECONDS");
    expect(canvas).toContain(":-480");
    expect(canvas).toContain("retrying once");
    expect(postgres).toContain("APT_GET_INSTALL_TIMEOUT_SECONDS");
    expect(postgres).toContain(":-240");
    expect(postgres).toContain("APT_STEP_TIMEOUT_SECONDS");
    expect(postgres).toContain(":-480");
    expect(postgres).toContain("retrying once");
  });

  it("rejects non-positive update timeouts before retrying apt-get update", () => {
    expectPositiveUpdateTimeoutValidatedBeforeRetry(
      readScript("scripts/github/prepare-apt.sh"),
    );
  });

  it("rejects non-positive install timeouts before retrying apt-get install", () => {
    const canvas = readScript("scripts/github/install-canvas-deps.sh");
    const postgres = readScript("scripts/github/install-postgresql-client.sh");

    expectPositiveInstallTimeoutValidatedBeforeRetry(canvas);
    expectPositiveInstallTimeoutValidatedBeforeRetry(postgres);
  });

  it("caps lint, migrate and smoke jobs and keeps the apt step budget below the smallest pinned job cap", () => {
    const ci = readScript(".github/workflows/ci.yml");
    const integration = readScript(".github/workflows/ci-integration.yml");

    expectJobLevelTimeout(jobBlock(ci, "lint"), "lint", 25);
    expectJobLevelTimeout(jobBlock(integration, "migrate"), "migrate", 50);
    expectJobLevelTimeout(jobBlock(integration, "smoke"), "smoke", 10);

    for (const scriptName of [
      "install-canvas-deps.sh",
      "install-postgresql-client.sh",
    ] as const) {
      const text = readScript(`scripts/github/${scriptName}`);
      const match =
        /APT_STEP_TIMEOUT_SECONDS="\$\{APT_STEP_TIMEOUT_SECONDS:-(\d+)\}"/.exec(
          text,
        );
      expect(match, scriptName).not.toBeNull();
      expect(Number(match![1])).toBeLessThan(10 * 60);
    }
  });

  it("never weakens apt package signature or TLS verification in any path", () => {
    const forbidden = [
      /--allow-unauthenticated/i,
      /\btrusted\s*=\s*yes\b/i,
      /AllowInsecureRepositories/i,
      /AllowDowngradeToInsecureRepositories/i,
      /--no-check-certificate/i,
      /Acquire::https::Verify-Peer/i,
      /Acquire::https::Verify-Host/i,
    ];

    for (const scriptName of aptScripts) {
      const text = readScript(`scripts/github/${scriptName}`);
      for (const pattern of forbidden) {
        expect(text, `${scriptName} must not match ${pattern}`).not.toMatch(
          pattern,
        );
      }
    }
  });
});

const ubuntuSources = [
  [
    "mirror-file",
    "mirror+file:/etc/apt/apt-mirrors.txt",
    "https://archive.ubuntu.com/ubuntu",
  ],
  [
    "HTTP Azure",
    "http://azure.archive.ubuntu.com/ubuntu",
    "https://archive.ubuntu.com/ubuntu",
  ],
  [
    "HTTPS Azure",
    "https://azure.archive.ubuntu.com/ubuntu/",
    "https://archive.ubuntu.com/ubuntu/",
  ],
  [
    "HTTP archive",
    "http://archive.ubuntu.com/ubuntu/",
    "https://archive.ubuntu.com/ubuntu/",
  ],
  [
    "HTTP security",
    "http://security.ubuntu.com/ubuntu",
    "https://security.ubuntu.com/ubuntu",
  ],
  [
    "HTTPS archive",
    "https://archive.ubuntu.com/ubuntu",
    "https://archive.ubuntu.com/ubuntu",
  ],
  [
    "HTTPS security",
    "https://security.ubuntu.com/ubuntu/",
    "https://security.ubuntu.com/ubuntu/",
  ],
] as const;

describeLinux("github apt prepares existing Ubuntu sources over HTTPS", () => {
  describe.each(["sources.list", "sources.list.d/ubuntu.list"])(
    "legacy %s",
    (file) => {
      it.each(ubuntuSources)(
        "normalizes %s without changing options, suites or components",
        (_name, inputUri, expectedUri) => {
          const fixture = aptFixture({
            [file]: `deb [arch=amd64,arm64 signed-by=/usr/share/keyrings/ubuntu-archive-keyring.gpg] ${inputUri} noble-updates main restricted universe multiverse\ndeb-src ${inputUri} noble-security main universe\n`,
          });
          const result = fixture.run();

          expect({
            status: result.status,
            sources: fixture.read(file),
          }).toEqual({
            status: 0,
            sources: `deb [arch=amd64,arm64 signed-by=/usr/share/keyrings/ubuntu-archive-keyring.gpg] ${expectedUri} noble-updates main restricted universe multiverse\ndeb-src ${expectedUri} noble-security main universe\n`,
          });
        },
      );
    },
  );

  it.each(ubuntuSources)(
    "normalizes Deb822 %s while preserving Signed-By and security pockets",
    (_name, inputUri, expectedUri) => {
      const file = "sources.list.d/ubuntu.sources";
      const fixture = aptFixture({
        [file]: `Types: deb deb-src\nURIs: ${inputUri}\nSuites: noble noble-updates noble-backports noble-security\nComponents: main restricted universe multiverse\nArchitectures: amd64 arm64\nSigned-By: /usr/share/keyrings/ubuntu-archive-keyring.gpg\n`,
      });
      const result = fixture.run();

      expect({ status: result.status, sources: fixture.read(file) }).toEqual({
        status: 0,
        sources: `Types: deb deb-src\nURIs: ${expectedUri}\nSuites: noble noble-updates noble-backports noble-security\nComponents: main restricted universe multiverse\nArchitectures: amd64 arm64\nSigned-By: /usr/share/keyrings/ubuntu-archive-keyring.gpg\n`,
      });
    },
  );

  it("normalizes official mirror-file entries while preserving unrelated entries", () => {
    const fixture = aptFixture({
      "apt-mirrors.txt":
        "http://azure.archive.ubuntu.com/ubuntu/\nhttps://azure.archive.ubuntu.com/ubuntu/\nhttp://archive.ubuntu.com/ubuntu/\nhttp://security.ubuntu.com/ubuntu/\nhttps://archive.ubuntu.com/ubuntu/\nhttp://mirror.example.org/ubuntu/\n",
    });
    const result = fixture.run();

    expect({
      status: result.status,
      mirrors: fixture.read("apt-mirrors.txt"),
    }).toEqual({
      status: 0,
      mirrors:
        "https://archive.ubuntu.com/ubuntu/\nhttps://archive.ubuntu.com/ubuntu/\nhttps://archive.ubuntu.com/ubuntu/\nhttps://security.ubuntu.com/ubuntu/\nhttps://archive.ubuntu.com/ubuntu/\nhttp://mirror.example.org/ubuntu/\n",
    });
  });

  it("preserves unrelated hosts, repository paths, comments and lookalike endpoints", () => {
    const sources =
      "deb http://mirror.example.org/ubuntu noble main\ndeb http://archive.ubuntu.com.example.org/ubuntu noble main\ndeb http://azure.archive.ubuntu.com.example.org/ubuntu noble main\ndeb http://security.ubuntu.com.example.org/ubuntu noble-security main\ndeb http://archive.ubuntu.com/ubuntu-other noble main\ndeb http://azure.archive.ubuntu.com/ubuntu-other noble main\ndeb http://security.ubuntu.com/ubuntu-other noble-security main\ndeb http://archive.ubuntu.com:8080/ubuntu noble main\ndeb mirror+file:/etc/apt/apt-mirrors.txt.other noble main\n# third-party note: http://archive.ubuntu.com/ubuntu\n";
    const fixture = aptFixture({ "sources.list.d/unrelated.list": sources });
    const result = fixture.run();

    expect({
      status: result.status,
      sources: fixture.read("sources.list.d/unrelated.list"),
    }).toEqual({ status: 0, sources });
  });

  it("preserves mixed Deb822 URI fields, continuation lines and embedded signing keys", () => {
    const file = "sources.list.d/mixed.sources";
    const fixture = aptFixture({
      [file]:
        "Types: deb\nURIs: http://archive.ubuntu.com/ubuntu/ http://mirror.example.org/ubuntu/\n http://security.ubuntu.com/ubuntu/\nSuites: noble noble-security\nComponents: main universe\nArchitectures: amd64\nSigned-By:\n -----BEGIN PGP PUBLIC KEY BLOCK-----\n .\n fixture-key-material\n -----END PGP PUBLIC KEY BLOCK-----\n\nTypes: deb\nURIs: http://vendor.example.org/packages\nSuites: stable\nComponents: main\nSigned-By: /usr/share/keyrings/vendor.gpg\n",
    });
    const result = fixture.run();

    expect({ status: result.status, sources: fixture.read(file) }).toEqual({
      status: 0,
      sources:
        "Types: deb\nURIs: https://archive.ubuntu.com/ubuntu/ http://mirror.example.org/ubuntu/\n https://security.ubuntu.com/ubuntu/\nSuites: noble noble-security\nComponents: main universe\nArchitectures: amd64\nSigned-By:\n -----BEGIN PGP PUBLIC KEY BLOCK-----\n .\n fixture-key-material\n -----END PGP PUBLIC KEY BLOCK-----\n\nTypes: deb\nURIs: http://vendor.example.org/packages\nSuites: stable\nComponents: main\nSigned-By: /usr/share/keyrings/vendor.gpg\n",
    });
  });

  it("leaves already-normalized source and mirror files unchanged on repeated preparation", () => {
    const files = {
      "sources.list":
        "deb https://archive.ubuntu.com/ubuntu noble-updates main\n",
      "sources.list.d/ubuntu.sources":
        "Types: deb\nURIs: https://security.ubuntu.com/ubuntu/\nSuites: noble-security\nComponents: main\nSigned-By: /usr/share/keyrings/ubuntu-archive-keyring.gpg\n",
      "apt-mirrors.txt":
        "https://archive.ubuntu.com/ubuntu/\nhttps://security.ubuntu.com/ubuntu/\n",
    };
    const fixture = aptFixture(files);
    const first = fixture.run();
    const second = fixture.run();

    expect({
      statuses: [first.status, second.status],
      files: Object.fromEntries(
        Object.keys(files).map((file) => [file, fixture.read(file)]),
      ),
    }).toEqual({ statuses: [0, 0], files });
  });

  it("remains idempotent after normalizing HTTP and Azure source forms", () => {
    const fixture = aptFixture({
      "sources.list": "deb http://azure.archive.ubuntu.com/ubuntu noble main\n",
      "sources.list.d/security.sources":
        "Types: deb\nURIs: http://security.ubuntu.com/ubuntu/\nSuites: noble-security\nComponents: main\nSigned-By: /usr/share/keyrings/ubuntu-archive-keyring.gpg\n",
    });
    const first = fixture.run();
    const second = fixture.run();

    expect({
      statuses: [first.status, second.status],
      archive: fixture.read("sources.list"),
      security: fixture.read("sources.list.d/security.sources"),
    }).toEqual({
      statuses: [0, 0],
      archive: "deb https://archive.ubuntu.com/ubuntu noble main\n",
      security:
        "Types: deb\nURIs: https://security.ubuntu.com/ubuntu/\nSuites: noble-security\nComponents: main\nSigned-By: /usr/share/keyrings/ubuntu-archive-keyring.gpg\n",
    });
  });

  it("retains the existing Microsoft .list disabling behavior", () => {
    const fixture = aptFixture({
      "sources.list.d/microsoft.list":
        "deb [arch=amd64 signed-by=/usr/share/keyrings/microsoft.gpg] https://packages.microsoft.com/repos/code stable main\n",
    });
    fixture.run();

    expect(fixture.read("sources.list.d/microsoft.list")).toBe(
      "# disabled by core CI apt prep: deb [arch=amd64 signed-by=/usr/share/keyrings/microsoft.gpg] https://packages.microsoft.com/repos/code stable main\n",
    );
  });

  it("retains the existing Microsoft Deb822 disabling behavior", () => {
    const sources =
      "Types: deb\nURIs: https://packages.microsoft.com/repos/code\nSuites: stable\nComponents: main\nSigned-By: /usr/share/keyrings/microsoft.gpg\n";
    const fixture = aptFixture({ "sources.list.d/microsoft.sources": sources });
    fixture.run();

    expect({
      originalExists: fixture.exists("sources.list.d/microsoft.sources"),
      disabledSources: fixture.read(
        "sources.list.d/microsoft.sources.disabled-by-core-ci",
      ),
    }).toEqual({ originalExists: false, disabledSources: sources });
  });

  it("sets only the established Acquire timeout and retry settings", () => {
    const fixture = aptFixture();
    fixture.run();

    expect(fixture.read("apt.conf.d/99-core-ci-timeouts")).toBe(
      'Acquire::http::Timeout "20";\nAcquire::https::Timeout "20";\nAcquire::Retries "2";\n',
    );
  });
});

const updateCalls = [
  "timeout --kill-after=10s 180s apt-get update",
  "apt-get update",
];
const installCases = [
  [
    "install-canvas-deps.sh",
    "libpixman-1-dev libcairo2-dev libpango1.0-dev libjpeg-dev libgif-dev librsvg2-dev",
  ],
  ["install-postgresql-client.sh", "postgresql-client"],
] as const;
const malformedTimeouts = [
  "0",
  "-1",
  "01",
  "1.5",
  "1s",
  "abc",
  " 20",
  "20 ",
  "1\n2",
];

describeLinux("github apt preserves bounded update behavior", () => {
  it("succeeds on the first update without another attempt or delay", () => {
    const result = aptFixture().run();

    expect({ status: result.status, calls: result.calls }).toEqual({
      status: 0,
      calls: updateCalls,
    });
  });

  it.each([100, 124, 137])(
    "recovers after update failure %i with exactly one bounded retry",
    (firstFailure) => {
      const result = aptFixture().run({ updateStatuses: [firstFailure, 0] });

      expect({ status: result.status, calls: result.calls }).toEqual({
        status: 0,
        calls: [...updateCalls, "sleep 5", ...updateCalls],
      });
    },
  );

  it.each([100, 124, 137])(
    "propagates the final update failure %i without a third attempt",
    (finalFailure) => {
      const result = aptFixture().run({ updateStatuses: [100, finalFailure] });

      expect({ status: result.status, calls: result.calls }).toEqual({
        status: finalFailure,
        calls: [...updateCalls, "sleep 5", ...updateCalls],
      });
    },
  );

  it("uses a configured positive update timeout with the existing kill grace", () => {
    const result = aptFixture().run({ env: { APT_GET_TIMEOUT_SECONDS: "21" } });

    expect({ status: result.status, calls: result.calls }).toEqual({
      status: 0,
      calls: ["timeout --kill-after=10s 21s apt-get update", "apt-get update"],
    });
  });

  it.each(malformedTimeouts)(
    "rejects malformed update timeout %j before invoking apt-get",
    (value) => {
      const result = aptFixture().run({
        env: { APT_GET_TIMEOUT_SECONDS: value },
      });

      expect({
        failed: result.status !== null && result.status !== 0,
        diagnostic: result.stderr.includes(
          "APT_GET_TIMEOUT_SECONDS must be a positive integer",
        ),
        calls: result.calls,
      }).toEqual({ failed: true, diagnostic: true, calls: [] });
    },
  );
});

describeLinux.each(installCases)(
  "github apt install entrypoint %s",
  (script, packages) => {
    const installCalls = [
      `timeout --kill-after=10s 240s apt-get install -y ${packages}`,
      `apt-get install -y ${packages}`,
    ];

    it("installs the exact existing packages once with the bounded default install timeout", () => {
      const result = aptFixture().run({ script });

      expect({ status: result.status, calls: result.calls }).toEqual({
        status: 0,
        calls: [...updateCalls, ...installCalls],
      });
    });

    it("recovers from an install timeout by repairing dpkg state and refreshing the index before one bounded retry", () => {
      const result = aptFixture().run({
        script,
        installStatuses: [124, 0],
        interruptDpkgOnFirstInstall: true,
      });

      expect({
        status: result.status,
        mentionsRepair: /repair/i.test(`${result.stdout}\n${result.stderr}`),
        calls: result.calls,
      }).toEqual({
        status: 0,
        mentionsRepair: true,
        calls: [
          ...updateCalls,
          ...installCalls,
          "timeout --kill-after=10s 240s dpkg --configure -a",
          "dpkg --configure -a",
          "sleep 5",
          ...updateCalls,
          "timeout --kill-after=10s 240s apt-get install -f -y",
          "apt-get install -f -y",
          ...installCalls,
        ],
      });
    });

    it("propagates a second install failure without a third attempt and names the install and source", () => {
      const result = aptFixture().run({ script, installStatuses: [100, 100] });

      expect({
        status: result.status,
        calls: result.calls,
        namesInstall: result.stderr.includes("apt-get install"),
        namesSourceHostOnly:
          result.stderr.includes("(https://archive.ubuntu.com)") &&
          !result.stderr.includes("(https://archive.ubuntu.com/ubuntu)"),
      }).toEqual({
        status: 100,
        calls: [
          ...updateCalls,
          ...installCalls,
          "sleep 5",
          ...updateCalls,
          ...installCalls,
        ],
        namesInstall: true,
        namesSourceHostOnly: true,
      });
    });

    it("repairs interrupted package state after a non-timeout unpack failure before retrying", () => {
      const result = aptFixture().run({
        script,
        installStatuses: [100, 0],
        interruptDpkgOnFirstInstall: true,
        unpackFailureOutput: true,
      });

      expect({
        status: result.status,
        mentionsRepair: /repair/i.test(`${result.stdout}\n${result.stderr}`),
        ranDpkgConfigure: result.calls.includes("dpkg --configure -a"),
        ranAptFixBroken: result.calls.includes("apt-get install -f -y"),
      }).toEqual({
        status: 0,
        mentionsRepair: true,
        ranDpkgConfigure: true,
        ranAptFixBroken: true,
      });
    });

    it("stops and names dpkg --configure -a if interrupted package repair fails", () => {
      const result = aptFixture().run({
        script,
        installStatuses: [124, 0],
        interruptDpkgOnFirstInstall: true,
        dpkgRepairStatus: 2,
      });

      expect({
        status: result.status,
        namesRepair: result.stderr.includes("dpkg --configure -a"),
        installCount: result.calls.filter((call) =>
          call.startsWith(`apt-get install -y ${packages}`),
        ).length,
      }).toEqual({
        status: 2,
        namesRepair: true,
        installCount: 1,
      });
    });

    it("stops and names apt-get install -f if broken-package repair fails before retry", () => {
      const result = aptFixture().run({
        script,
        installStatuses: [124, 0],
        interruptDpkgOnFirstInstall: true,
        aptFixBrokenStatus: 100,
      });

      expect({
        status: result.status,
        namesRepair: result.stderr.includes("apt-get install -f"),
        installCount: result.calls.filter((call) =>
          call.startsWith(`apt-get install -y ${packages}`),
        ).length,
      }).toEqual({
        status: 100,
        namesRepair: true,
        installCount: 1,
      });
    });

    it("does not retry package installation if the pre-retry index refresh fails", () => {
      const result = aptFixture().run({
        script,
        updateStatuses: [0, 100, 100],
        installStatuses: [100, 0],
      });

      expect({ status: result.status, calls: result.calls }).toEqual({
        status: 100,
        calls: [
          ...updateCalls,
          ...installCalls,
          "sleep 5",
          ...updateCalls,
          "sleep 5",
          ...updateCalls,
        ],
      });
    });

    it("does not install packages after metadata preparation fails twice", () => {
      const result = aptFixture().run({ script, updateStatuses: [124, 124] });

      expect({ status: result.status, calls: result.calls }).toEqual({
        status: 124,
        calls: [...updateCalls, "sleep 5", ...updateCalls],
      });
    });

    it("accepts a configured positive install timeout with the existing kill grace", () => {
      const result = aptFixture().run({
        script,
        env: { APT_GET_INSTALL_TIMEOUT_SECONDS: "241" },
      });

      expect({ status: result.status, calls: result.calls }).toEqual({
        status: 0,
        calls: [
          ...updateCalls,
          `timeout --kill-after=10s 241s apt-get install -y ${packages}`,
          `apt-get install -y ${packages}`,
        ],
      });
    });

    it("clamps per-attempt timeouts to APT_STEP_TIMEOUT_SECONDS minus kill grace", () => {
      const result = aptFixture().run({
        script,
        env: { APT_STEP_TIMEOUT_SECONDS: "45" },
      });
      const timeoutMatches = result.calls
        .map((call) => /^timeout --kill-after=10s (\d+)s /.exec(call))
        .filter((match): match is RegExpExecArray => match !== null)
        .map((match) => Number(match[1]));

      expect(result.status).toBe(0);
      expect(timeoutMatches).toHaveLength(2);
      for (const seconds of timeoutMatches) {
        expect(seconds).toBeGreaterThan(0);
        expect(seconds).toBeLessThanOrEqual(35);
      }
    });

    it("stops with exit 124 before invoking apt-get when step budget leaves no room for kill grace", () => {
      const result = aptFixture().run({
        script,
        env: { APT_STEP_TIMEOUT_SECONDS: "10" },
      });

      expect({
        status: result.status,
        calls: result.calls,
        mentionsBudget: result.stderr.includes("step time budget"),
      }).toEqual({
        status: 124,
        calls: [],
        mentionsBudget: true,
      });
    });

    it.each(malformedTimeouts)(
      "rejects malformed step timeout %j before invoking apt-get",
      (value) => {
        const result = aptFixture().run({
          script,
          env: { APT_STEP_TIMEOUT_SECONDS: value },
        });

        expect({
          failed: result.status !== null && result.status !== 0,
          diagnostic: result.stderr.includes(
            "APT_STEP_TIMEOUT_SECONDS must be a positive integer",
          ),
          calls: result.calls,
        }).toEqual({ failed: true, diagnostic: true, calls: [] });
      },
    );

    it.each(malformedTimeouts)(
      "rejects malformed install timeout %j before invoking installation",
      (value) => {
        const result = aptFixture().run({
          script,
          env: { APT_GET_INSTALL_TIMEOUT_SECONDS: value },
        });

        expect({
          failed: result.status !== null && result.status !== 0,
          diagnostic: result.stderr.includes(
            "APT_GET_INSTALL_TIMEOUT_SECONDS must be a positive integer",
          ),
          calls: result.calls,
        }).toEqual({ failed: true, diagnostic: true, calls: updateCalls });
      },
    );
  },
);

const runnerImageAptFiles = {
  "apt-mirrors.txt":
    "http://azure.archive.ubuntu.com/ubuntu/\nhttp://archive.ubuntu.com/ubuntu/\n",
  "sources.list.d/ubuntu.sources":
    "Types: deb\nURIs: mirror+file:/etc/apt/apt-mirrors.txt\nSuites: resolute resolute-updates resolute-backports\nComponents: main restricted universe multiverse\nSigned-By: /usr/share/keyrings/ubuntu-archive-keyring.gpg\n\nTypes: deb\nURIs: http://security.ubuntu.com/ubuntu/\nSuites: resolute-security\nComponents: main restricted universe multiverse\nSigned-By: /usr/share/keyrings/ubuntu-archive-keyring.gpg\n",
};

describeLinux(
  "github apt survives official archive outage via runner image mirror (AL-2671)",
  () => {
    it.each(installCases)(
      "%s falls back to the runner image mirror when official archive update fails or exits 0 with warnings",
      (script) => {
        const fixture = aptFixture(runnerImageAptFiles);
        const result = fixture.run({
          script,
          unreachableHosts: ["archive.ubuntu.com", "security.ubuntu.com"],
          forceZeroWarningOnUnreachable: true,
        });

        expect({
          status: result.status,
          unableToLocate: result.stderr.includes("Unable to locate package"),
        }).toEqual({ status: 0, unableToLocate: false });
        expect(fixture.exists("apt.conf.d/99-core-ci-error-mode")).toBe(false);
        expect(result.updateUris).toHaveLength(2);
        expect(result.updateUris[0]).toContain(
          "https://archive.ubuntu.com/ubuntu",
        );
        expect(result.updateUris[1]).toBe(
          "http://azure.archive.ubuntu.com/ubuntu/ http://azure.archive.ubuntu.com/ubuntu/",
        );
        expect(result.installUris).toEqual([
          "http://azure.archive.ubuntu.com/ubuntu/ http://azure.archive.ubuntu.com/ubuntu/",
        ]);
        expect(fixture.read("sources.list.d/ubuntu.sources")).toContain(
          "Signed-By: /usr/share/keyrings/ubuntu-archive-keyring.gpg",
        );
      },
    );

    it.each(installCases)(
      "%s also installs through a direct Azure mirror in legacy sources.list when official archive is unreachable",
      (script) => {
        const fixture = aptFixture({
          "sources.list":
            "deb [arch=amd64 signed-by=/usr/share/keyrings/ubuntu-archive-keyring.gpg] http://azure.archive.ubuntu.com/ubuntu resolute main universe\ndeb [arch=amd64 signed-by=/usr/share/keyrings/ubuntu-archive-keyring.gpg] http://security.ubuntu.com/ubuntu resolute-security main universe\n",
        });
        const result = fixture.run({
          script,
          unreachableHosts: ["archive.ubuntu.com", "security.ubuntu.com"],
        });

        expect({
          status: result.status,
          unableToLocate: result.stderr.includes("Unable to locate package"),
        }).toEqual({ status: 0, unableToLocate: false });
        expect(result.updateUris).toHaveLength(2);
        expect(result.updateUris[0]).toContain(
          "https://archive.ubuntu.com/ubuntu",
        );
        expect(result.updateUris[1]).toBe(
          "http://azure.archive.ubuntu.com/ubuntu http://azure.archive.ubuntu.com/ubuntu",
        );
        expect(result.installUris).toEqual([
          "http://azure.archive.ubuntu.com/ubuntu http://azure.archive.ubuntu.com/ubuntu",
        ]);
        expect(fixture.read("sources.list")).toContain(
          "[arch=amd64 signed-by=/usr/share/keyrings/ubuntu-archive-keyring.gpg]",
        );
      },
    );

    it.each(installCases)(
      "%s fails without attempting install and names both sources when official archive and runner image mirror are both unreachable",
      (script) => {
        const fixture = aptFixture(runnerImageAptFiles);
        const result = fixture.run({
          script,
          unreachableHosts: [
            "archive.ubuntu.com",
            "security.ubuntu.com",
            "azure.archive.ubuntu.com",
          ],
        });
        const output = `${result.stdout}\n${result.stderr}`;

        const scriptDiagnosticLines = output
          .split("\n")
          .filter((line) => line.startsWith("apt-get update (index refresh)"));

        expect({
          failed: result.status !== null && result.status !== 0,
          installCalls: result.calls.filter((call) =>
            call.includes("apt-get install"),
          ),
          mentionsOfficialHostOnly: scriptDiagnosticLines.some(
            (line) =>
              line.includes("(https://archive.ubuntu.com)") &&
              !line.includes("/ubuntu"),
          ),
          mentionsFallbackHostOnly: scriptDiagnosticLines.some(
            (line) =>
              line.includes("(http://azure.archive.ubuntu.com)") &&
              !line.includes("/ubuntu"),
          ),
          mentionsRefresh: /index refresh|apt-get update/i.test(result.stderr),
        }).toEqual({
          failed: true,
          installCalls: [],
          mentionsOfficialHostOnly: true,
          mentionsFallbackHostOnly: true,
          mentionsRefresh: true,
        });
      },
    );

    it("never prints credentialed mirror URLs on update failure", () => {
      const fixture = aptFixture({
        "apt-mirrors.txt":
          "http://ci-user:top-secret-token@mirror.example.org/ubuntu/\n",
        "sources.list.d/ubuntu.sources":
          "Types: deb\nURIs: mirror+file:/etc/apt/apt-mirrors.txt\nSuites: resolute\nComponents: main\nSigned-By: /usr/share/keyrings/ubuntu-archive-keyring.gpg\n",
      });
      const result = fixture.run({
        unreachableHosts: [
          "archive.ubuntu.com",
          "security.ubuntu.com",
          "mirror.example.org",
        ],
      });
      const output = `${result.stdout}\n${result.stderr}`;

      expect(result.status).toBe(100);
      expect(output).not.toContain("top-secret-token");
      expect(output).not.toContain("ci-user:");
      expect(
        result.updateUris.some((entry) => entry.includes("mirror.example.org")),
      ).toBe(false);
      expect(result.updateUris).toEqual([
        "https://archive.ubuntu.com/ubuntu",
        "https://archive.ubuntu.com/ubuntu",
      ]);
    });

    it.each(installCases)(
      "%s uses only the official HTTPS archive with no extra attempt or delay when healthy",
      (script, packages) => {
        const fixture = aptFixture(runnerImageAptFiles);
        const result = fixture.run({
          script,
          unreachableHosts: [],
        });

        expect({
          status: result.status,
          calls: result.calls,
          updateUris: result.updateUris,
          installUris: result.installUris,
        }).toEqual({
          status: 0,
          calls: [
            ...updateCalls,
            `timeout --kill-after=10s 240s apt-get install -y ${packages}`,
            `apt-get install -y ${packages}`,
          ],
          updateUris: [
            "https://archive.ubuntu.com/ubuntu https://security.ubuntu.com/ubuntu/",
          ],
          installUris: [
            "https://archive.ubuntu.com/ubuntu https://security.ubuntu.com/ubuntu/",
          ],
        });
      },
    );

    it.each(installCases)(
      "%s ignores an unrelated third-party feed failure with a warning when Ubuntu indexes arrive and leaves no strict config behind",
      (script, packages) => {
        const fixture = aptFixture({
          ...runnerImageAptFiles,
          "sources.list.d/third-party.list":
            "deb https://third-party.example.invalid/repo resolute main\n",
        });
        const result = fixture.run({
          script,
          unreachableHosts: ["third-party.example.invalid"],
        });

        expect({
          status: result.status,
          calls: result.calls,
          strictConfLeftBehind: fixture.exists(
            "apt.conf.d/99-core-ci-error-mode",
          ),
          warnsUnrelated:
            /warning/i.test(result.stderr) &&
            result.stderr.includes("https://third-party.example.invalid"),
          updateCount: result.updateUris.length,
        }).toEqual({
          status: 0,
          calls: [
            ...updateCalls,
            `timeout --kill-after=10s 240s apt-get install -y ${packages}`,
            `apt-get install -y ${packages}`,
          ],
          strictConfLeftBehind: false,
          warnsUnrelated: true,
          updateCount: 1,
        });
      },
    );

    it("runs apt-get update under LC_ALL=C so localized warnings cannot defeat failure detection", () => {
      const fixture = aptFixture(runnerImageAptFiles);
      const result = fixture.run({
        unreachableHosts: ["archive.ubuntu.com", "security.ubuntu.com"],
        forceZeroWarningOnUnreachable: true,
        checkLocale: true,
        env: { LC_ALL: "fr_FR.UTF-8" },
      });

      expect(result.status).toBe(0);
      expect(result.updateUris).toHaveLength(2);
      expect(result.updateUris[1]).toBe(
        "http://azure.archive.ubuntu.com/ubuntu/ http://azure.archive.ubuntu.com/ubuntu/",
      );
    });

    it.each(installCases)(
      "%s fails closed when apt-get update reports an unattributable error",
      (script) => {
        const fixture = aptFixture(runnerImageAptFiles);
        const result = fixture.run({
          script,
          unattributableUpdateError: true,
        });

        expect({
          status: result.status,
          installCalls: result.calls.filter((call) =>
            call.includes("apt-get install"),
          ),
        }).toEqual({ status: 100, installCalls: [] });
      },
    );

    it("reverses only its own fallback rewrite on a later step without reviving deleted or edited files", () => {
      const fixture = aptFixture({
        ...runnerImageAptFiles,
        "sources.list.d/extra-removed.list":
          "deb https://extra-a.example.org/apt resolute main\n",
        "sources.list.d/extra-edited.list":
          "deb https://extra-b.example.org/apt resolute main\n",
      });
      const first = fixture.run({
        script: "install-canvas-deps.sh",
        unreachableHosts: ["archive.ubuntu.com", "security.ubuntu.com"],
      });
      expect(first.status).toBe(0);

      fixture.remove("sources.list.d/extra-removed.list");
      fixture.write(
        "sources.list.d/extra-edited.list",
        "deb https://extra-b.example.org/apt resolute main universe\n",
      );
      fixture.write(
        "sources.list.d/extra-added.list",
        "deb https://extra-c.example.org/apt resolute main\n",
      );
      fixture.write(
        "sources.list.d/ubuntu.sources",
        `# edited between steps\n${fixture.read("sources.list.d/ubuntu.sources")}`,
      );

      const second = fixture.run({
        script: "install-postgresql-client.sh",
        unreachableHosts: [],
      });

      expect({
        status: second.status,
        removedStillGone: !fixture.exists("sources.list.d/extra-removed.list"),
        editedPreserved: fixture.read("sources.list.d/extra-edited.list"),
        addedPreserved: fixture.exists("sources.list.d/extra-added.list"),
        ubuntuCommentPreserved: fixture
          .read("sources.list.d/ubuntu.sources")
          .startsWith("# edited between steps\n"),
        officialRestored: second.updateUris[0]?.split(" ").sort(),
      }).toEqual({
        status: 0,
        removedStillGone: true,
        editedPreserved:
          "deb https://extra-b.example.org/apt resolute main universe\n",
        addedPreserved: true,
        ubuntuCommentPreserved: true,
        officialRestored: [
          "https://archive.ubuntu.com/ubuntu",
          "https://extra-b.example.org/apt",
          "https://extra-c.example.org/apt",
          "https://security.ubuntu.com/ubuntu/",
        ],
      });
    });

    it("reverses a non-Azure fallback mirror back to official HTTPS on a later call without copying saved files", () => {
      const fixture = aptFixture({
        "apt-mirrors.txt": "http://mirror.example.org/ubuntu/\n",
        "sources.list.d/ubuntu.sources":
          runnerImageAptFiles["sources.list.d/ubuntu.sources"],
      });
      const first = fixture.run({
        script: "install-canvas-deps.sh",
        unreachableHosts: ["archive.ubuntu.com", "security.ubuntu.com"],
      });
      expect(first.status).toBe(0);
      expect(first.installUris).toEqual([
        "http://mirror.example.org/ubuntu/ http://mirror.example.org/ubuntu/",
      ]);

      fixture.write(
        "sources.list.d/ubuntu.sources",
        `# keep edit\n${fixture.read("sources.list.d/ubuntu.sources")}`,
      );
      const second = fixture.run({
        script: "install-postgresql-client.sh",
        unreachableHosts: [],
      });

      expect(second.status).toBe(0);
      expect(second.updateUris).toEqual([
        "https://archive.ubuntu.com/ubuntu https://security.ubuntu.com/ubuntu/",
      ]);
      expect(
        fixture
          .read("sources.list.d/ubuntu.sources")
          .startsWith("# keep edit\n"),
      ).toBe(true);
    });

    it("ignores an incomplete snapshot directory left by a failed copy and captures a fresh snapshot", () => {
      const fixture = aptFixture(runnerImageAptFiles);
      fixture.mkdir(".core-ci-image-sources/sources.list.d");
      const result = fixture.run({
        script: "install-canvas-deps.sh",
        unreachableHosts: ["archive.ubuntu.com", "security.ubuntu.com"],
      });

      expect(result.status).toBe(0);
      expect(result.updateUris).toHaveLength(2);
      expect(result.updateUris[1]).toBe(
        "http://azure.archive.ubuntu.com/ubuntu/ http://azure.archive.ubuntu.com/ubuntu/",
      );
    });

    it("ignores a disabled stanza referencing the mirror list when discovering fallback", () => {
      const fixture = aptFixture({
        "apt-mirrors.txt": "http://azure.archive.ubuntu.com/ubuntu/\n",
        "sources.list.d/ubuntu.sources":
          "Types: deb\nURIs: mirror+file:/etc/apt/apt-mirrors.txt\nSuites: resolute\nComponents: main\nEnabled: no\nSigned-By: /usr/share/keyrings/ubuntu-archive-keyring.gpg\n\nTypes: deb\nURIs: http://archive.ubuntu.com/ubuntu/\nSuites: resolute resolute-updates\nComponents: main\nSigned-By: /usr/share/keyrings/ubuntu-archive-keyring.gpg\n",
      });
      const result = fixture.run({
        script: "install-canvas-deps.sh",
        unreachableHosts: ["archive.ubuntu.com", "security.ubuntu.com"],
      });

      expect({
        status: result.status,
        mentionsNoFallback: result.stderr.includes(
          "no runner image fallback mirror available",
        ),
        usedAzure: result.updateUris.some((entry) =>
          entry.includes("azure.archive.ubuntu.com"),
        ),
      }).toEqual({
        status: 100,
        mentionsNoFallback: true,
        usedAzure: false,
      });
    });

    it("ignores a disabled stanza with a direct Azure URI when discovering fallback", () => {
      const fixture = aptFixture({
        "sources.list.d/ubuntu.sources":
          "Types: deb\nURIs: http://azure.archive.ubuntu.com/ubuntu/\nSuites: resolute\nComponents: main\nEnabled: no\nSigned-By: /usr/share/keyrings/ubuntu-archive-keyring.gpg\n\nTypes: deb\nURIs: http://archive.ubuntu.com/ubuntu/\nSuites: resolute\nComponents: main\nSigned-By: /usr/share/keyrings/ubuntu-archive-keyring.gpg\n",
      });
      const result = fixture.run({
        script: "install-postgresql-client.sh",
        unreachableHosts: ["archive.ubuntu.com", "security.ubuntu.com"],
      });

      expect({
        status: result.status,
        mentionsNoFallback: result.stderr.includes(
          "no runner image fallback mirror available",
        ),
        usedAzure: result.updateUris.some((entry) =>
          entry.includes("azure.archive.ubuntu.com"),
        ),
      }).toEqual({
        status: 100,
        mentionsNoFallback: true,
        usedAzure: false,
      });
    });

    it("skips mirror-list entries with unsupported restrictions and selects an unrestricted priority entry", () => {
      const fixture = aptFixture({
        "apt-mirrors.txt":
          "http://suite-only.example.org/ubuntu/ suite:resolute\nhttp://arch-only.example.org/ubuntu/ arch:amd64\nhttp://azure.archive.ubuntu.com/ubuntu/ priority:1\n",
        "sources.list.d/ubuntu.sources":
          runnerImageAptFiles["sources.list.d/ubuntu.sources"],
      });
      const result = fixture.run({
        script: "install-canvas-deps.sh",
        unreachableHosts: ["archive.ubuntu.com", "security.ubuntu.com"],
      });

      expect(result.status).toBe(0);
      expect(result.updateUris).toHaveLength(2);
      expect(result.updateUris[1]).toBe(
        "http://azure.archive.ubuntu.com/ubuntu/ http://azure.archive.ubuntu.com/ubuntu/",
      );
    });

    it("reports no fallback when every mirror-list entry carries unsupported restrictions", () => {
      const fixture = aptFixture({
        "apt-mirrors.txt":
          "http://suite-only.example.org/ubuntu/ suite:resolute\nhttp://arch-only.example.org/ubuntu/ arch:amd64\n",
        "sources.list.d/ubuntu.sources":
          runnerImageAptFiles["sources.list.d/ubuntu.sources"],
      });
      const result = fixture.run({
        script: "install-postgresql-client.sh",
        unreachableHosts: ["archive.ubuntu.com", "security.ubuntu.com"],
      });

      expect({
        status: result.status,
        mentionsNoFallback: result.stderr.includes(
          "no runner image fallback mirror available",
        ),
        usedRestricted: result.updateUris.some((entry) =>
          entry.includes("suite-only.example.org"),
        ),
      }).toEqual({
        status: 100,
        mentionsNoFallback: true,
        usedRestricted: false,
      });
    });

    it.each([
      "https://mirror.example/ubuntu?secret",
      "https://mirror.example/ubuntu?sig=abc",
      "https://mirror.example/ubuntu#frag",
    ])(
      "rejects mirror URI %s containing a query or fragment and never echoes it",
      (mirrorUri) => {
        const fixture = aptFixture({
          "apt-mirrors.txt": `${mirrorUri}\n`,
          "sources.list.d/ubuntu.sources":
            runnerImageAptFiles["sources.list.d/ubuntu.sources"],
        });
        const result = fixture.run({
          unreachableHosts: [
            "archive.ubuntu.com",
            "security.ubuntu.com",
            "mirror.example",
          ],
        });
        const output = `${result.stdout}\n${result.stderr}`;

        expect({
          status: result.status,
          echoedMirror: output.includes(mirrorUri),
          echoedToken:
            output.includes("?secret") ||
            output.includes("sig=abc") ||
            output.includes("#frag"),
          mentionsNoFallback: result.stderr.includes(
            "no runner image fallback mirror available",
          ),
        }).toEqual({
          status: 100,
          echoedMirror: false,
          echoedToken: false,
          mentionsNoFallback: true,
        });
      },
    );

    it("hands a path-bearing fallback mirror to apt while printing only scheme and host in script diagnostics", () => {
      const mirrorUri = "https://mirror.example.org/opaque-token-123/ubuntu";
      const fixture = aptFixture({
        "apt-mirrors.txt": `${mirrorUri}\n`,
        "sources.list.d/ubuntu.sources":
          runnerImageAptFiles["sources.list.d/ubuntu.sources"],
      });
      const result = fixture.run({
        script: "install-canvas-deps.sh",
        unreachableHosts: ["archive.ubuntu.com", "security.ubuntu.com"],
        installStatuses: [100, 100],
      });
      const scriptLines = `${result.stdout}\n${result.stderr}`
        .split("\n")
        .filter((line) => /^apt-get (update|install) /.test(line));

      expect(result.status).toBe(100);
      expect(result.updateUris[1]).toContain(mirrorUri);
      expect(scriptLines.length).toBeGreaterThan(0);
      expect(
        scriptLines.some((line) =>
          line.includes("(https://mirror.example.org)"),
        ),
      ).toBe(true);
      expect(
        scriptLines.some(
          (line) =>
            line.includes("opaque-token-123") || line.includes("/ubuntu"),
        ),
      ).toBe(false);
    });

    it("prints only scheme and host in its own warning when a credentialed third-party feed handed to apt fails", () => {
      const fixture = aptFixture({
        ...runnerImageAptFiles,
        "sources.list.d/partner.list":
          "deb https://ci-user:top-secret-token@partner.example.org/private/apt resolute main\n",
      });
      const result = fixture.run({
        script: "install-postgresql-client.sh",
        unreachableHosts: ["partner.example.org"],
      });
      const warningLines = result.stderr
        .split("\n")
        .filter((line) => /^Warning: /.test(line));

      expect(result.status).toBe(0);
      expect(result.updateUris[0]).toContain(
        "https://ci-user:top-secret-token@partner.example.org/private/apt",
      );
      expect(warningLines).toHaveLength(1);
      expect(warningLines[0]).toContain("https://partner.example.org");
      expect(warningLines[0]).not.toContain("top-secret-token");
      expect(warningLines[0]).not.toContain("ci-user");
      expect(warningLines[0]).not.toContain("/private/apt");
    });

    it.each(installCases)(
      "%s tracks the step budget on a monotonic clock so a 180s wall-clock rollback cannot extend it, and stops on advancing time",
      (script, packages) => {
        const fixture = aptFixture(runnerImageAptFiles);
        const result = fixture.run({
          script,
          updateStatuses: [124, 0],
          installStatuses: [124, 0],
          timeoutAdvances: [180, 180, 105],
          sleepAdvancesClock: true,
          dateEpochs: [1700001000, 1700000820, 1700000820, 1700000820],
        });

        expect({
          status: result.status,
          elapsedSeconds: result.elapsedSeconds,
          mentionsBudget: result.stderr.includes("step time budget (480s)"),
          calls: result.calls,
        }).toEqual({
          status: 124,
          elapsedSeconds: 470,
          mentionsBudget: true,
          calls: [
            "timeout --kill-after=10s 180s apt-get update",
            "apt-get update",
            "sleep 5",
            "timeout --kill-after=10s 180s apt-get update",
            "apt-get update",
            `timeout --kill-after=10s 105s apt-get install -y ${packages}`,
            `apt-get install -y ${packages}`,
          ],
        });
      },
    );

    it.each(["3601", "99999999999999999999"])(
      "rejects out-of-range timeout %s across update, install, and step variables before arithmetic",
      (oversized) => {
        const updateRes = aptFixture().run({
          env: { APT_GET_TIMEOUT_SECONDS: oversized },
        });
        const stepRes = aptFixture().run({
          script: "install-canvas-deps.sh",
          env: { APT_STEP_TIMEOUT_SECONDS: oversized },
        });
        const installRes = aptFixture().run({
          script: "install-postgresql-client.sh",
          env: { APT_GET_INSTALL_TIMEOUT_SECONDS: oversized },
        });

        expect({
          updateFailed: updateRes.status !== 0 && updateRes.calls.length === 0,
          stepFailed: stepRes.status !== 0 && stepRes.calls.length === 0,
          installFailed:
            installRes.status !== 0 &&
            installRes.calls.every((call) => !call.includes("apt-get install")),
        }).toEqual({
          updateFailed: true,
          stepFailed: true,
          installFailed: true,
        });
      },
    );

    it.each(installCases)(
      "%s stays on the fallback mirror during the pre-retry refresh instead of re-hanging on the official archive",
      (script) => {
        const fixture = aptFixture(runnerImageAptFiles);
        const result = fixture.run({
          script,
          unreachableHosts: ["archive.ubuntu.com", "security.ubuntu.com"],
          unreachableExitStatus: 124,
          installStatuses: [100, 0],
          timeoutAdvances: ["auto", 5, 240, "auto", 5],
          sleepAdvancesClock: true,
        });

        expect({
          status: result.status,
          updateUris: result.updateUris,
          installUris: result.installUris,
        }).toEqual({
          status: 0,
          updateUris: [
            "https://archive.ubuntu.com/ubuntu https://security.ubuntu.com/ubuntu/",
            "http://azure.archive.ubuntu.com/ubuntu/ http://azure.archive.ubuntu.com/ubuntu/",
            "http://azure.archive.ubuntu.com/ubuntu/ http://azure.archive.ubuntu.com/ubuntu/",
          ],
          installUris: [
            "http://azure.archive.ubuntu.com/ubuntu/ http://azure.archive.ubuntu.com/ubuntu/",
            "http://azure.archive.ubuntu.com/ubuntu/ http://azure.archive.ubuntu.com/ubuntu/",
          ],
        });
      },
    );

    it.each(installCases)(
      "%s reserves enough remaining budget for the fallback source when the first source hangs under a tight budget",
      (script) => {
        const fixture = aptFixture(runnerImageAptFiles);
        const result = fixture.run({
          script,
          unreachableHosts: ["archive.ubuntu.com", "security.ubuntu.com"],
          unreachableExitStatus: 124,
          timeoutAdvances: ["auto", 5, 5],
          sleepAdvancesClock: true,
          env: { APT_STEP_TIMEOUT_SECONDS: "80" },
        });

        expect({
          status: result.status,
          firstUpdateCall: result.calls[0],
          updateUris: result.updateUris,
          installUris: result.installUris,
        }).toEqual({
          status: 0,
          firstUpdateCall: "timeout --kill-after=10s 27s apt-get update",
          updateUris: [
            "https://archive.ubuntu.com/ubuntu https://security.ubuntu.com/ubuntu/",
            "http://azure.archive.ubuntu.com/ubuntu/ http://azure.archive.ubuntu.com/ubuntu/",
          ],
          installUris: [
            "http://azure.archive.ubuntu.com/ubuntu/ http://azure.archive.ubuntu.com/ubuntu/",
          ],
        });
      },
    );
  },
);
