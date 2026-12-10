---
name: session-report
description: Generate an explorable HTML report of Claude Code session usage (tokens, cache, subagents, skills, expensive prompts) from ~/.claude/projects transcripts.
disable-model-invocation: true
---

# Session Report

Produce a self-contained HTML report of Claude Code usage and save it to the current working directory.

## Steps

1. **Get data.** Run the bundled analyzer (default window: last 7 days; honor a different range if the user passed one, e.g. `24h`, `30d`, or `all`). The script `analyze-sessions.mjs` lives in the same directory as this SKILL.md — use its absolute path:

   ```sh
   node <skill-dir>/analyze-sessions.mjs --json --since 7d > /tmp/session-report.json
   ```

   For all-time, omit `--since`.

2. **Read** `/tmp/session-report.json`. Skim `overall`, `by_project`, `by_subagent_type`, `by_skill`, `cache_breaks`, `top_prompts`.

3. **Copy the template** (also bundled alongside this SKILL.md) to the output path in the current working directory:

   ```sh
   cp <skill-dir>/template.html ./session-report-$(date +%Y%m%d-%H%M).html
   ```

4. **Edit the output file** (use Edit, not Write — preserve the template's JS/CSS):
   - Replace the contents of `<script id="report-data" type="application/json">` with the full JSON from step 1. The page's JS renders the hero total, all tables, bars, and drill-downs from this blob automatically.
   - Fill the `<!-- AGENT: anomalies -->` block with **3–5 one-line findings**. Express figures as a **% of total tokens** wherever possible (total = `overall.input_tokens.total + overall.output_tokens`). One line per finding, exact markup:
     ```html
     <div class="take bad">
       <div class="fig">41.2%</div>
       <div class="txt">
         <b>cc-monitor</b> consumed 41% of the week across just 3 sessions
       </div>
     </div>
     ```
     Classes: `.take bad` for waste/anomalies (red), `.take good` for healthy signals (green), `.take info` for neutral facts (blue). The `.fig` is one short number (a %, a count, or a multiplier like `12×`). The `.txt` is one plain-English sentence naming the project/skill/prompt; wrap the subject in `<b>`. Look for: a project or skill eating a disproportionate share, cache-hit <85%, a single prompt >2% of total, subagent types averaging >1M tokens/call, cache breaks clustering.
   - Fill the `<!-- AGENT: optimizations -->` block (at the **bottom** of the page) with 1–4 `<div class="callout">` suggestions tied to specific rows (e.g. "`/weekly-status` spawned 7 subagents for 8.1% of total — scope it to fewer parallel agents").
   - Do not restructure existing sections.

5. **Report** the saved file path to the user. Do not open it or render it.

## Notes

- The template is the source of interactivity (sorting, expand/collapse, block-char bars). Your job is data + narrative, not markup.
- Keep commentary terse and specific — reference actual project names, numbers, timestamps from the JSON.
- `top_prompts` already includes subagent tokens and rolls task-notification continuations into the originating prompt.
- If the JSON is >2MB, trim `top_prompts` to 100 entries and `cache_breaks` to 100 before embedding (they should already be capped).

<!-- CORE-OVERLAY-START -->

## This repository (Asymmetric-al/core)

Adapted from the `session-report` skill in Anthropic's [claude-plugins-official](https://github.com/anthropics/claude-plugins-official/tree/4e594c24ccc40b701c7e2966896132f353cb8503/plugins/session-report) marketplace (Apache-2.0). Modified by Asymmetric-al/core: the frontmatter adds `disable-model-invocation: true` and this overlay was added. `template.html` is upstream, byte for byte, and `analyze-sessions.mjs` is upstream except for one removed lint comment. Provenance is in `references/upstream.md`, and `LICENSE` is the plugin's Apache-2.0 text.

On conflict, the current user request, root `AGENTS.md`, the nearest nested `AGENTS.md`, and the matching `docs/ai/rules/*` rulebook win over this skill.

### Triggers

- The user invokes `/session-report` (Claude Code, Cursor, T3 Code) or `$session-report` (Codex), optionally with a window such as `24h`, `30d` or `all`.
- To cut what a Claude-powered app costs to run, use `cost-optimize` instead. This skill measures the coding agents themselves.

### Workflow

1. **Transcripts.** The analyzer reads Claude Code transcripts only, including Claude sessions that T3 Code runs. Codex and Cursor sessions use other formats and are not counted, so say so in the report. A Claude Code profile with `CLAUDE_CONFIG_DIR` set keeps its transcripts under that directory, so pass `--dir "${CLAUDE_CONFIG_DIR:-$HOME/.claude}/projects"` instead of relying on the default `~/.claude/projects`.
2. **Paths.** Write the JSON and the HTML report to the session's scratch directory, or a path the user names, instead of `/tmp` and the working directory. Read the JSON from where you wrote it.
3. **Embedding.** Step 4 above pastes the JSON verbatim into `<script id="report-data" type="application/json">`. A recorded prompt that contains `</script>` would end that element early: the report then fails to parse, and any markup after it runs when the page opens. Insert the JSON with every `<` written as `\u003c`, which `JSON.parse` reads back as `<`, instead of pasting it:

   ```sh
   node -e 'const fs=require("fs");const [json,html]=process.argv.slice(1);const data=fs.readFileSync(json,"utf8").trim().replace(/</g,"\\u003c");fs.writeFileSync(html,fs.readFileSync(html,"utf8").replace(/(<script id="report-data" type="application\/json">)[\s\S]*?(<\/script>)/,(m,open,close)=>open+data+close));' "$JSON" "$HTML"
   ```

4. **Privacy.** The report quotes prompts from every project in those transcripts, including any secret someone pasted. Never commit it or copy it into the repository. Never upload or share it unless the user asks. Opening the HTML fetches Google Fonts, its only network request.
5. **Findings.** Tie each anomaly and optimization to a row in the data. When a finding points at a Core skill, subagent or instruction file, name the file. A suggested change to it is a proposal: the user decides, and edits go to the canonical source (`docs/ai/skills/`, `.cursor/agents/`) before `bun run skills:sync`.

### Checklist

- [ ] `--dir` points at the active Claude Code profile's `projects` directory
- [ ] The JSON went into the report with every `<` written as `\u003c`
- [ ] The JSON and HTML were written outside the repository; neither was committed or shared
- [ ] The report says that Codex and Cursor usage is not included

Edit this canonical copy in `docs/ai/skills/session-report/` before running `bun run skills:sync`, then run `bun run skills:verify`.

<!-- CORE-OVERLAY-END -->
