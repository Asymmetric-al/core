"""Read the seven CI-plan measures from GitHub, local Git history and optional local evidence."""

import argparse
import json
import os
import re
import statistics
import subprocess
import sys
import tempfile
from datetime import date, datetime, time, timezone
from itertools import islice
from pathlib import Path

REPOSITORY = "Asymmetric-al/core"


def gh(*args):
    command = subprocess.run(["gh", *args], capture_output=True)
    if command.returncode:
        raise RuntimeError("GitHub read failed (exit %s)" % command.returncode)
    return json.loads(command.stdout)


def pages(endpoint, key=None):
    for number in range(1, sys.maxsize):
        separator = "&" if "?" in endpoint else "?"
        response = gh("api", f"repos/{REPOSITORY}/{endpoint}{separator}per_page=100&page={number}")
        page = response[key] if key else response
        yield from page
        if len(page) < 100:
            break


def timestamp(value):
    return datetime.fromisoformat(value.replace("Z", "+00:00"))


def share(count, total):
    return f"{count} of {total} ({count / total:.1%})" if total else "unavailable (no observations)"


def median(values):
    return f"{statistics.median(values):.1f}" if values else "unavailable"


def gate_measure(since):
    counts = {"success": 0, "failure": 0, "timed_out": 0}
    excluded = 0
    endpoint = "actions/workflows/ci.yml/runs?event=pull_request"
    cap = 1000
    for count, run in enumerate(islice(pages(endpoint, "workflow_runs"), cap), 1):
        created = timestamp(run["created_at"])
        if created.date() < since:
            break
        if count == cap:
            print(f"1. GitHub's {cap:,}-run cap was reached. Coverage extends back to {created.isoformat()}; earlier runs in the requested window may be missing.")
        if run["status"] != "completed":
            continue
        jobs = pages(f"actions/runs/{run['id']}/attempts/1/jobs", "jobs")
        gate = next((j for j in jobs if j["name"] == "ci-gate"), {})
        outcome = gate.get("conclusion")
        if outcome == "cancelled":
            annotations = pages(f"check-runs/{gate['id']}/annotations")
            if any(
                note.get("path") == ".github"
                and note.get("annotation_level") == "failure"
                and note.get("message", "").startswith("The job has exceeded the maximum execution time")
                for note in annotations
            ):
                outcome = "timed_out"
        if outcome in counts:
            counts[outcome] += 1
        else:
            excluded += 1
    total = sum(counts.values())
    red = total - counts["success"]
    print(f"1. First-attempt CI gate failures: {share(red, total)}; {excluded} missing/cancelled. Baseline 9.5%; widen local checks at 20%.")


def local_measures(since, evidence):
    start = datetime.combine(since, time.min, timezone.utc).timestamp()
    if evidence is None:
        print("2. Handoffs: unavailable (supply --evidence-dir)")
        print("3. Push waits: unavailable (supply --evidence-dir)")
        return
    handoffs = [f for f in (evidence / "handoffs").glob("*.md") if f.stat().st_mtime >= start and not f.name.startswith("ci-")]
    load_phrase = re.compile(r"pass(?:ed|es)? (?:when run )?alone|passed in isolation|load[- ]timeout|timed out under load", re.I)
    mentions = sum(bool(load_phrase.search(f.read_text(encoding="utf-8", errors="replace"))) for f in handoffs)
    print(f"2. Handoffs mentioning a load timeout or isolated pass: {share(mentions, len(handoffs))}. Baseline 36/222; target under 5%.")
    patterns = ["tmp/push-logs/*.log", "tmp/pr*/*push*.log", "logs/push-*.log"]
    logs = {f for pattern in patterns for f in evidence.glob(pattern) if f.stat().st_mtime >= start}
    waits = []
    for f in logs:
        contents = f.read_text(encoding="utf-8", errors="replace")
        opened = re.search(r"=== push[^\n]*\((\d\d):(\d\d):\d\d\)", contents)
        attempt = re.search(r"attempt 1: head \w+[^\n]*?load [\d.]+ at (\d\d):(\d\d)", contents)
        if opened and attempt:
            minutes = lambda match: int(match[1]) * 60 + int(match[2])
            waits.append((minutes(attempt) - minutes(opened)) % 1440)
    print(f"3. Pushes waiting over 10 minutes: {share(sum(w > 10 for w in waits), len(waits))}; {len(logs)-len(waits)} unparsed. Baseline 5/72; target zero.")


def merged_measure(since):
    merged = []
    hours = []
    for pr in pages("pulls?state=closed&base=develop&sort=updated&direction=desc"):
        if timestamp(pr["updated_at"]).date() < since:
            break
        if pr["merged_at"] and timestamp(pr["merged_at"]).date() >= since:
            hours.append((timestamp(pr["merged_at"]) - timestamp(pr["created_at"])).total_seconds() / 3600)
            merged.append((pr["merge_commit_sha"], pr["head"]["sha"]))
    print(f"4. Hours from opening to merge: median {median(hours)} across {len(hours)} PRs. Baseline 2.95h.")
    return merged


def job_measures(since, limit):
    waits, browser = [], []
    runs = gh("run", "list", "-R", REPOSITORY, "--status", "completed", "--created", f">={since}",
              "--limit", str(limit), "--json", "databaseId,createdAt,workflowName,attempt")
    for run in runs:
        browser_jobs = {}
        for job in pages(f"actions/runs/{run['databaseId']}/attempts/{run['attempt']}/jobs", "jobs"):
            if job["conclusion"] != "skipped" and job["created_at"] and job["started_at"]:
                waits.append((timestamp(job["started_at"]) - timestamp(job["created_at"])).total_seconds())
            if job["name"].partition(" (")[0] in ("test-e2e", "test-e2e-cms", "test-e2e-data-tools"):
                browser_jobs[job["name"]] = job
        if run["attempt"] != 1 or run["workflowName"] != "CI Integration" or "test-e2e" not in browser_jobs:
            continue
        if all(job["conclusion"] == "success" and job.get("completed_at") for job in browser_jobs.values()):
            finish = max(timestamp(job["completed_at"]) for job in browser_jobs.values())
            browser.append((finish - timestamp(run["createdAt"])).total_seconds() / 60)
    print(f"5. Job creation to start over 60s: {share(sum(t > 60 for t in waits), len(waits))} in {len(runs)} sampled runs. Baseline 1/9212; revisit budget above 1%.")
    print(f"6. Successful full-browser rounds: median {median(browser)} minutes ({len(browser)} runs). Baseline 41.8m; target about 32.5m.")


def catch_up_measure(merged, repository):
    def git(*args, env=None, check=True):
        return subprocess.run(["git", "-C", str(repository), *args], capture_output=True, text=True, env=env, check=check)
    common = Path(git("rev-parse", "--path-format=absolute", "--git-common-dir").stdout.strip())
    seen = set()
    clean = manual = missing = 0
    with tempfile.TemporaryDirectory() as objects:
        env = dict(os.environ, GIT_OBJECT_DIRECTORY=objects, GIT_ALTERNATE_OBJECT_DIRECTORIES=str(common / "objects"))
        for merge, head in merged:
            commits = git("rev-list", "--first-parent", "--parents", f"{merge}^1..{head}", check=False)
            if commits.returncode:
                missing += 1
                continue
            develop = set(git("rev-list", "--first-parent", merge + "^1").stdout.splitlines())
            for line in commits.stdout.splitlines():
                parents = line.split()
                if len(parents) != 3 or parents[2] not in develop or parents[0] in seen:
                    continue
                seen.add(parents[0])
                replay = git("merge-tree", "--write-tree", *parents[1:], env=env, check=False)
                if replay.returncode not in (0, 1):
                    missing += 1
                elif replay.returncode == 1 or replay.stdout.splitlines()[0] != git("rev-parse", parents[0] + "^{tree}").stdout.strip():
                    manual += 1
                else:
                    clean += 1
    print(f"7. Catch-up merges needing a hand: {share(manual, manual + clean)}; {missing} unavailable histories/replays. Baseline 21%; owner revisits below 5%.")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--since", type=date.fromisoformat, required=True)
    parser.add_argument("--runs", type=int, default=120, help="completed runs sampled for measures 5 and 6")
    parser.add_argument("--evidence-dir", type=Path, help="optional local handoffs/ and push-log root; only counts are printed")
    parser.add_argument("--repo-dir", type=Path, default=Path.cwd(), help="local Git checkout for catch-up replays")
    args = parser.parse_args()
    if args.runs < 1:
        parser.error("--runs must be positive")
    errors = []
    def read(label, operation, *arguments):
        try:
            return operation(*arguments)
        except (OSError, RuntimeError, ValueError, KeyError, subprocess.SubprocessError) as error:
            errors.append(label)
            print(f"{label} unavailable ({type(error).__name__})")
            return None
    read("1", gate_measure, args.since)
    read("2–3", local_measures, args.since, args.evidence_dir)
    merged = read("4", merged_measure, args.since)
    read("5–6", job_measures, args.since, args.runs)
    if merged is not None:
        read("7", catch_up_measure, merged, args.repo_dir)
    else:
        print("7 unavailable (merged PRs could not be read)")
    return int(bool(errors))


if __name__ == "__main__":
    sys.exit(main())
