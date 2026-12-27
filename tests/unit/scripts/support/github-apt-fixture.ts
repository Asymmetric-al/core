import { spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

import { afterEach, describe } from "vitest";

export const describeLinux = describe.skipIf(process.platform !== "linux");

export const TIMEOUT_FLAG = "timeout --kill-after=10s";

export const POSITIVE_INSTALL_TIMEOUT_PATTERN =
  '[[ "$APT_GET_INSTALL_TIMEOUT_SECONDS" =~ ^[1-9][0-9]*$ ]]';

export const POSITIVE_UPDATE_TIMEOUT_PATTERN =
  '[[ "$APT_GET_TIMEOUT_SECONDS" =~ ^[1-9][0-9]*$ ]]';

export const aptScripts = [
  "prepare-apt.sh",
  "install-postgresql-client.sh",
] as const;

export type AptScript = (typeof aptScripts)[number];

export const updateCalls = [
  "timeout --kill-after=10s 180s apt-get update",
  "apt-get update",
];

export const installCases = [
  ["install-postgresql-client.sh", "postgresql-client"],
] as const;

export const malformedTimeouts = [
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

export const ubuntuSources = [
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

export const runnerImageAptFiles = {
  "apt-mirrors.txt":
    "http://azure.archive.ubuntu.com/ubuntu/\nhttp://archive.ubuntu.com/ubuntu/\n",
  "sources.list.d/ubuntu.sources":
    "Types: deb\nURIs: mirror+file:/etc/apt/apt-mirrors.txt\nSuites: resolute resolute-updates resolute-backports\nComponents: main restricted universe multiverse\nSigned-By: /usr/share/keyrings/ubuntu-archive-keyring.gpg\n\nTypes: deb\nURIs: http://security.ubuntu.com/ubuntu/\nSuites: resolute-security\nComponents: main restricted universe multiverse\nSigned-By: /usr/share/keyrings/ubuntu-archive-keyring.gpg\n",
};

export function readScript(relativePath: string): string {
  return readFileSync(relativePath, "utf-8");
}

export const outlastTwoProcessScans = `source '${path.resolve("scripts/github/apt-own-processes.sh")}'
for _ in 1 2 3; do apt_record_descendants "$$"; done
/usr/bin/sleep 1`;

const fixtureRoots: string[] = [];

export function lockHolderRunning(pid: number | undefined) {
  if (pid === undefined) {
    return false;
  }

  try {
    process.kill(pid, 0);

    return true;
  } catch {
    return false;
  }
}

export function endLockHolder(pid: number | undefined) {
  if (pid !== undefined && lockHolderRunning(pid)) {
    process.kill(pid, "SIGKILL");
  }
}

afterEach(() => {
  for (const root of fixtureRoots.splice(0)) {
    const holder = path.join(root, "state", "holder");

    if (existsSync(holder)) {
      endLockHolder(Number.parseInt(readFileSync(holder, "utf-8"), 10));
    }

    rmSync(root, { recursive: true, force: true });
  }
});

export type AptRunOptions = {
  script?: AptScript;
  packages?: string[];
  updateStatuses?: number[];
  installStatuses?: number[];
  unreachableHosts?: string[];
  unreachableExitStatus?: number;
  forceZeroWarningOnUnreachable?: boolean;
  checkLocale?: boolean;
  unattributableUpdateError?: boolean;
  timeoutAdvances?: (number | "auto" | "auto-grace" | "auto-grace-tick")[];
  sleepAdvancesClock?: boolean;
  dateEpochs?: number[];
  interruptDpkgOnFirstInstall?: boolean;
  unpackFailureOutput?: boolean;
  dpkgRepairStatus?: number;
  dpkgDependencyChainFailure?: boolean;
  aptFixBrokenStatus?: number;
  lockHolder?: "first-install" | "not-started-here";
  breakClockOnTimeoutCall?: number;
  initialClockContent?: string;
  removeClockBeforeRun?: boolean;
  env?: Record<string, string>;
};

export function aptFixture(files: Record<string, string> = {}) {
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

  for (const script of readdirSync("scripts/github").filter((name) =>
    name.endsWith(".sh"),
  )) {
    writeFileSync(
      path.join(root, "scripts", "github", script),
      readScript(`scripts/github/${script}`),
    );
  }

  for (const [file, contents] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(aptDir, file)), { recursive: true });
    writeFileSync(path.join(aptDir, file), contents);
  }

  symlinkSync(process.execPath, path.join(binDir, "node"));

  for (const file of [
    "scripts/lib/psql.mjs",
    "packages/env/src/database-url.mjs",
  ]) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), readScript(file));
  }

  const fakes = {
    psql: `if [ -n "\${CLIENT_CLOCK:-}" ]; then printf '%s.00 0.00\\n' "$CLIENT_CLOCK" > "$FIXTURE_STATE/clock"; fi
[[ "$*" == "--version" && -n "\${CLIENT_VERSION:-}" ]] || exit 1
echo "psql (PostgreSQL) $CLIENT_VERSION"
exit "\${CLIENT_STATUS:-0}"`,
    pg_dump: `if [ -n "\${DUMP_CLOCK:-}" ]; then printf '%s.00 0.00\\n' "$DUMP_CLOCK" > "$FIXTURE_STATE/clock"; fi
[[ "$*" == "--version" && -n "\${DUMP_VERSION:-}" ]] || exit 1
echo "pg_dump (PostgreSQL) $DUMP_VERSION"`,
    sudo: `for argument in "$@"; do
  case "$argument" in
    /*) case "$argument" in "$FIXTURE_ROOT"/*) ;; *) echo "refusing host path: $argument" >&2; exit 97 ;; esac ;;
  esac
done
exec "$@"`,
    timeout: `if [[ "\${3:-}" == pg_dump || "\${3:-}" == node ]]; then
  printf '%s %s %s\\n' "$1" "$2" "$3" >> "$FIXTURE_STATE/probes"
  exec /usr/bin/timeout "$@"
fi
printf 'timeout %s\\n' "$*" >> "$FIXTURE_STATE/calls"
if [ "$#" -lt 3 ] || [ "$1" != "--kill-after=10s" ]; then exit 96; fi
bound_seconds="\${2%s}"
shift 2
set +e
"$@"
cmd_status=$?
set -e
t_count=0
if [ -f "$FIXTURE_STATE/timeout-count" ]; then read -r t_count < "$FIXTURE_STATE/timeout-count"; fi
t_count=$((t_count + 1))
printf '%s\\n' "$t_count" > "$FIXTURE_STATE/timeout-count"
if [ -f "$FIXTURE_STATE/timeout-advances" ]; then
  advance=$(sed -n "\${t_count}p" "$FIXTURE_STATE/timeout-advances")
  if [ "$advance" = "auto" ]; then
    if [ "$cmd_status" -eq 137 ]; then
      advance=$((bound_seconds + 10))
    elif [ "$cmd_status" -eq 124 ]; then
      advance="$bound_seconds"
    else
      advance=5
    fi
  elif [ "$advance" = "auto-grace" ]; then
    if [ "$cmd_status" -eq 124 ] || [ "$cmd_status" -eq 137 ]; then
      advance=$((bound_seconds + 10))
    else
      advance=5
    fi
  elif [ "$advance" = "auto-grace-tick" ]; then
    if [ "$cmd_status" -eq 124 ] || [ "$cmd_status" -eq 137 ]; then
      advance=$((bound_seconds + 11))
    else
      advance=5
    fi
  fi
  if [ -n "$advance" ] && [ -f "$FIXTURE_STATE/clock" ]; then
    IFS='. ' read -r now_sec _ < "$FIXTURE_STATE/clock"
    printf '%s.00 0.00\\n' "$((now_sec + advance))" > "$FIXTURE_STATE/clock"
  fi
fi
if [ -f "$FIXTURE_STATE/break-clock-on-timeout-call" ]; then
  read -r break_at < "$FIXTURE_STATE/break-clock-on-timeout-call"
  if [ "$t_count" -eq "$break_at" ]; then
    rm -f "$FIXTURE_STATE/clock"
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
lock_holder=""
if [ -f "$FIXTURE_STATE/holder" ]; then read -r lock_holder < "$FIXTURE_STATE/holder"; fi
if [ "$operation" = "install" ] && [ -n "$lock_holder" ] && kill -0 "$lock_holder" 2>/dev/null; then
  printf 'E: Could not get lock /var/lib/dpkg/lock-frontend. It is held by process %s (apt-get)\\n' "$lock_holder" >&2
  exit 100
fi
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
if [ "$operation" = "install" ] && [ "$count" -eq 1 ] && [ -f "$FIXTURE_STATE/lock-holder-on-first-install" ]; then
  /usr/bin/sleep 30 > /dev/null 2>&1 < /dev/null &
  printf '%s\\n' "$!" > "$FIXTURE_STATE/holder"
  ${outlastTwoProcessScans}
fi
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
      printf '%s\\n' "$host" >> "$FIXTURE_STATE/contacted-hosts"
      is_ubuntu_uri=0
      case "$host" in
        *.ubuntu.com|ubuntu.com|mirror.example.org|regional-mirror.example.net) is_ubuntu_uri=1 ;;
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
lock_holder=""
if [ -f "$FIXTURE_STATE/holder" ]; then read -r lock_holder < "$FIXTURE_STATE/holder"; fi
if [ -n "$lock_holder" ] && kill -0 "$lock_holder" 2>/dev/null; then
  printf 'dpkg: error: dpkg frontend lock was locked by another process with pid %s\\n' "$lock_holder" >&2
  exit 2
fi
if [ "\${1:-}" = "--configure" ] && [ "\${2:-}" = "-a" ]; then
  if [ -f "$FIXTURE_STATE/dpkg-dependency-chain-failure" ]; then
    rm -f "$FIXTURE_STATE/dpkg-interrupted"
    printf 'dpkg: dependency problems prevent configuration of fixture-pkg\\n' >&2
    exit 1
  fi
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
      return readFileSync(path.join(aptDir, file), "utf-8");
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
      packages = [],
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
      dpkgDependencyChainFailure = false,
      aptFixBrokenStatus,
      lockHolder,
      breakClockOnTimeoutCall,
      initialClockContent = "1000.00 0.00\n",
      removeClockBeforeRun = false,
      env = {},
    }: AptRunOptions = {}) {
      writeFileSync(path.join(stateDir, "calls"), "");
      writeFileSync(path.join(stateDir, "probes"), "");
      writeFileSync(path.join(stateDir, "update-uris"), "");
      writeFileSync(path.join(stateDir, "install-uris"), "");
      writeFileSync(path.join(stateDir, "contacted-hosts"), "");

      if (removeClockBeforeRun) {
        rmSync(path.join(stateDir, "clock"), { force: true });
      } else {
        writeFileSync(path.join(stateDir, "clock"), initialClockContent);
      }

      rmSync(path.join(stateDir, "index-ready"), { force: true });
      rmSync(path.join(stateDir, "timeout-count"), { force: true });
      rmSync(path.join(stateDir, "date-count"), { force: true });
      rmSync(path.join(stateDir, "dpkg-interrupted"), { force: true });

      const setFlag = (name: string, enabled: boolean, value = "1\n") => {
        if (enabled) {
          writeFileSync(path.join(stateDir, name), value);
        } else {
          rmSync(path.join(stateDir, name), { force: true });
        }
      };

      setFlag(
        "unreachable-exit-status",
        unreachableExitStatus !== undefined,
        `${unreachableExitStatus}\n`,
      );
      setFlag("interrupt-dpkg-on-first-install", interruptDpkgOnFirstInstall);
      setFlag("unpack-failure-output", unpackFailureOutput);
      setFlag(
        "dpkg-repair-status",
        dpkgRepairStatus !== undefined,
        `${dpkgRepairStatus}\n`,
      );
      setFlag("dpkg-dependency-chain-failure", dpkgDependencyChainFailure);
      setFlag(
        "apt-fix-broken-status",
        aptFixBrokenStatus !== undefined,
        `${aptFixBrokenStatus}\n`,
      );
      setFlag("lock-holder-on-first-install", lockHolder === "first-install");
      rmSync(path.join(stateDir, "holder"), { force: true });

      if (lockHolder === "not-started-here") {
        const foreign = spawn("/usr/bin/sleep", ["30"], {
          detached: true,
          stdio: "ignore",
        });

        foreign.unref();
        writeFileSync(path.join(stateDir, "holder"), `${foreign.pid}\n`);
      }

      setFlag(
        "timeout-advances",
        timeoutAdvances !== undefined,
        `${(timeoutAdvances ?? []).join("\n")}\n`,
      );
      setFlag("sleep-advances-clock", sleepAdvancesClock);
      setFlag(
        "date-epochs",
        dateEpochs !== undefined,
        `${(dateEpochs ?? []).join("\n")}\n`,
      );
      setFlag(
        "unreachable-hosts",
        unreachableHosts !== undefined,
        `${(unreachableHosts ?? []).join("\n")}\n`,
      );
      setFlag("force-zero-warning", forceZeroWarningOnUnreachable);
      setFlag("check-locale", checkLocale);
      setFlag("unattributable-error", unattributableUpdateError);
      setFlag(
        "break-clock-on-timeout-call",
        breakClockOnTimeoutCall !== undefined,
        `${breakClockOnTimeoutCall}\n`,
      );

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

      const result = spawnSync(
        "bash",
        [`scripts/github/${script}`, ...packages],
        {
          cwd: root,
          encoding: "utf-8",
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
        },
      );

      const holderPath = path.join(stateDir, "holder");

      const holder = existsSync(holderPath)
        ? Number.parseInt(readFileSync(holderPath, "utf-8"), 10)
        : undefined;

      const clockPath = path.join(stateDir, "clock");

      const finalClock = existsSync(clockPath)
        ? Number.parseInt(
            readFileSync(clockPath, "utf-8").split(/[.\s]/)[0] ?? "1000",
            10,
          )
        : Number.NaN;

      return {
        status: result.status,
        stderr: result.stderr,
        stdout: result.stdout,
        error: result.error,
        holder,
        holderRunning: lockHolderRunning(holder),
        elapsedSeconds: Number.isNaN(finalClock)
          ? Number.NaN
          : finalClock - 1000,
        probes: readFileSync(path.join(stateDir, "probes"), "utf-8")
          .split("\n")
          .filter(Boolean),
        calls: readFileSync(path.join(stateDir, "calls"), "utf-8")
          .split("\n")
          .filter(Boolean),
        updateUris: readFileSync(path.join(stateDir, "update-uris"), "utf-8")
          .split("\n")
          .filter(Boolean),
        installUris: readFileSync(path.join(stateDir, "install-uris"), "utf-8")
          .split("\n")
          .filter(Boolean),
        contactedHosts: readFileSync(
          path.join(stateDir, "contacted-hosts"),
          "utf-8",
        )
          .split("\n")
          .filter(Boolean),
      };
    },
  };
}
