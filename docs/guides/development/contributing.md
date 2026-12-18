# Contributing Guide

Welcome to the Asymmetric.al codebase! This guide will help you get started quickly.
The "Give Hope" tenant you may see in the UI is a demo/test frontend and not the organization.

Where an example in this guide disagrees with `AGENTS.md`, a nested `AGENTS.md` or a
`docs/ai/rules/*` rulebook, those sources govern.

Use the Node.js 24 LTS version in `.node-version` and the Bun version in
`.bun-version`. Setup and `ci:preflight` check the approved Node major and
minimum patch before running other checks. CI pins the exact checkpoint.

## Quick Start

Follow the canonical Quickstart in `README.md`:

```bash
# Credential-free Mission Control sandbox:
bun run setup:mission-control:cloud
bun run dev:mission-control

# Hosted Supabase app development:
bun run setup
# set these required values in .env.local:
# NEXT_PUBLIC_SUPABASE_URL
# NEXT_PUBLIC_SUPABASE_ANON_KEY
bun run dev
bun run verify
```

Stripe credentials are optional and only required when testing donation flows.

For Cursor Cloud Agent Mission Control work, use:

```bash
bun run setup:mission-control:cloud
bun run dev:mission-control
```

This installs dependencies, verifies skill mirrors, and starts the admin app at `http://localhost:3030` with gitignored Cloud Agent defaults. Existing explicit `E2E_AUTH_BYPASS=false` values are preserved unless you pass `--force-bypass`. Replace placeholders in `.env.local` before testing live Supabase data or real auth.

Optional MCP tooling configuration for contributors is documented in `docs/mcp-config.example.toml`.

### Nia (MCP) usage (repo-scoped)

If you use Nia for repo search, follow the canonical policy in [`docs/ai/nia.md`](../../ai/nia.md). Short version:

- Contributors use their own Nia API key and subscribe to the public `Asymmetric-al/core` indexed source (never share keys).
- Configure Nia MCP in user/global MCP settings, not committed project config, because MCP headers contain credentials.
- Keep optional local scratch in the ignored `docs/ai/working-set.local.md` (`docs/ai/nia.md`) and use `docs/ai/stack-registry.md` to select accurate stack tags. The tracked `docs/ai/working-set.md` is a historical record; do not overwrite it.
- Nia search calls must include the required preamble at the top of the `query` string when the tool accepts one.
- Always scope Nia tool calls to `Asymmetric-al/core`; if you must search outside, justify it and then run a scoped pass back inside this repo.
- Do not commit `.nia-sync/` or local Nia config; current local sync uses the `nia` CLI from `npx nia-wizard@latest`, not the deprecated `nia-sync` package.

### Exa (MCP) usage (external research)

If you use Exa for external technical or nonprofit/missions domain research, follow the canonical workflow in [`docs/ai/exa.md`](../../ai/exa.md) and the Core overlay in [`docs/ai/skills/research/SKILL.md`](../../ai/skills/research/SKILL.md). Short version:

- Configure Exa personally (T3 Code **Settings → Tools** on the Core project with T3's secret store is preferred; standalone client examples live in `docs/ai/exa.md` and `docs/mcp-config.example.toml`). Do not add `exa` to committed `.mcp.json`, `.cursor/mcp.json`, or `.codex/config.toml`, and never pass `?exaApiKey=` in a URL.
- Use the curated fail-closed endpoint (`?tools=web_search_exa,web_fetch_exa,web_search_advanced_exa&dynamicHighlights=true&login`) so separately billed `agent_run` stays disabled and missing credentials fail closed.
- Prefer local Core source, OpenSpec, installed framework docs (`node_modules/next/dist/docs/`, `node_modules/@tanstack/*/skills`), and specialized MCP/CLI tools first; use Exa when discovery, live freshness (`maxAgeHours`), corroboration, JS/PDF extraction, or domain research adds value.
- Treat external findings as evidence to verify locally, never as accepted Core requirements.

---

## Development Workflow

Normal work branches from and opens a pull request to `develop`.

- **Internal team developers** use the canonical repository as `origin`, update
  `origin/develop`, create a feature branch, and push that branch to `origin`.
- **Readers without Core write access** can fork for their own use, but cannot
  open a Core pull request while collaborator-only creation is enabled.

```bash
# Internal
git fetch origin
git switch develop
git pull --ff-only origin develop
git switch -c feature/AL-123-short-title

```

GitHub access authorizes people and approved automation. Commit metadata does
not. Core is public to read, while new issues and PRs require collaborator
access. Organization members who develop Core need Write or higher access; see
`docs/ops/github-access.md` for onboarding and agent command rules. Keep source
and Git writes in your normal authenticated development environment.

### Before You Code

1. **Pull the latest development base** using the internal or external command above.
2. **Create a feature branch** that includes the `AL-###` key.
3. **Understand the area**: Read relevant code and check `docs/guides/architecture/overview.md`

### While Coding

1. **Run type checking**: Keep `bun run typecheck` passing
2. **Follow patterns**: Match existing code style in the file/module
3. **Test locally**: Verify changes work on desktop and mobile viewports

### Before Committing

Use `bun run lint:fast -- <paths>` for untyped JS/TS feedback and
`bun run format <paths>` to format only the files you intend to change.
The read-only commit hook rejects partially staged files. If you use
`bun run fix -- <paths>`, review the diff, run `bun run typecheck` and
affected tests, then stage again. See the [quality rulebook](../../ai/rules/code-quality.md).

```bash
# Local checks sized by the change (docs/ai/rules/general.md, CI gate): the
# tests that name a file you changed. git push then runs the fast profile
# (bun run ci:preflight -- --fast) itself, so do not run it separately. --run
# runs the test files of the root Vitest configuration and prints the others
# as "not run here": run each of those with its own runner. Required CI runs
# the whole suites on every push to a same-repository pull request; the full
# profile (bun run ci:preflight) is for a machine you do not share.
node scripts/verify/tests-naming-changes.mjs --run

# After font asset or loader changes, in Linux/WSL with Playwright Chromium
bun run verify:fonts:offline

# React/Next.js cleanup audit, when relevant
bun run react-doctor:first-party -- --full --offline --fail-on none

# Find the spec for the route or visible words that changed.
git grep -l -e '/support' -e 'Support Hub' -- tests/e2e
# With the local servers and test environment from its CI step:
node scripts/run-with-ci-env.mjs -- node node_modules/@playwright/test/cli.js test tests/e2e/support-hub.smoke.spec.ts --project=chromium --workers=1
```

A release pull request runs the complete `test:e2e:production-gate` list in CI.

### PR Checks (Required)

GitHub's live branch rules determine the required contexts. See
`docs/ci.md#branch-protection` for the dated inventory; workflow job existence
alone does not prove that GitHub requires that context. The canonical repository
has no `main` branch; do not create or target one.

For ownership and full review policy, see `docs/guides/development/code-review-and-ownership.md`.

## Code Standards

### TypeScript

- **Strict mode enabled** - All code must pass strict type checking
- **No `any` types** - Use `unknown` or proper types instead
- **Explicit return types** - For exported functions
- **Interface over type** - For object shapes (unless union/intersection needed)

```typescript
// Good
interface UserProps {
  name: string;
  email: string;
}

export function formatUser(user: UserProps): string {
  return `${user.name} <${user.email}>`;
}

// Avoid
export function formatUser(user: any) {
  return `${user.name} <${user.email}>`;
}
```

### React Components

- **Named exports** - Prefer `export function Component()` over `export default`
- **Props interface** - Define props interface above component
- **Hooks first** - All hooks at the top of the component
- **No inline functions in JSX** - Extract to handlers or use `useCallback`

```typescript
// Good
interface ButtonProps {
  label: string
  onClick: () => void
  disabled?: boolean
}

export function SubmitButton({ label, onClick, disabled }: ButtonProps) {
  return (
    <Button onClick={onClick} disabled={disabled}>
      {label}
    </Button>
  )
}
```

### Styling (Tailwind CSS)

- **Mobile-first** - Start with mobile styles, add responsive modifiers
- **Use design tokens** - Use semantic tokens such as `bg-card`, `text-muted-foreground` and `border-border`; do not hard-code `zinc-*` utilities (`packages/ui/AGENTS.md`)
- **Consistent spacing** - Use responsive padding: `p-3 sm:p-4 lg:p-6`
- **Utility classes** - Use globals.css utilities: `container-responsive`, `section-gap`

```typescript
// Good - responsive, uses design system
<Card className="p-4 sm:p-6 rounded-xl border-border">

// Avoid - hard-coded values, not responsive
<Card className="p-[17px] rounded-[9px] border-gray-300">
```

### Imports

Order imports as follows:

1. React/Next.js
2. Third-party libraries
3. Internal absolute imports (`@/...`)
4. Relative imports
5. Types (with `type` keyword)

```typescript
// 1. React/Next
import { useState, useEffect } from "react";
import Link from "next/link";

// 2. Third-party
import { format } from "date-fns";

// 3. Internal absolute
import { Button } from "@asym/ui/components/shadcn/button";
import { cn } from "@asym/ui/lib/utils";

// 4. Relative
import { MetricCard } from "./metric-card";

// 5. Types
import type { MetricCardProps } from "./metric-card";
```

---

## Turborepo Workflow

Turbo orchestrates workspace tasks. For the complete lint gate, use the
root script that CI runs; the fast preflight runs its parts on what a push
changed.

### Common Commands

```bash
# Local dev
bunx turbo run dev

# Repository lint, including all three ESLint bridges
bun run lint

# Workspace tasks
bunx turbo run typecheck build

# Format check
bun run format:check
```

Turbo caching is disabled for `lint` and `lint:query`. A filtered workspace
`lint` runs only typed Oxlint for that workspace.

### Remote Cache (Internal Only)

Remote caching uses **Vercel Remote Cache** and is enabled for internal PRs and protected branch CI. Fork PRs are not supported.

- **CI env vars** (stored in GitHub secrets/vars, never committed):
  - `TURBO_TOKEN` (secret)
  - `TURBO_TEAM` (team slug; variable or secret)

### Env Hashing Policy (Build)

Build cache keys must reflect only env vars that impact build output.

- **Included**: `NEXT_PUBLIC_*` plus any non-public envs that are used at build time (e.g., `GOOGLE_SITE_VERIFICATION`, `BING_SITE_VERIFICATION`).
- **Excluded**: runtime-only or unrelated envs that do not affect build output.

Avoid footguns:

- Don’t include unrelated envs (causes unnecessary cache misses).
- Don’t bake timestamps or release IDs unless you want cache invalidation.
- Keep wildcards minimal and intentional.

### Cache Correctness Validation Matrix

Run the following after changes to confirm caching is correct:

| Change                                                                  | Command                          | Expected Result                 | Evidence                      |
| ----------------------------------------------------------------------- | -------------------------------- | ------------------------------- | ----------------------------- |
| Change a source file                                                    | `bunx turbo run build`           | Cache miss for `build`          | Task re-executes              |
| Change a relevant env var                                               | `bunx turbo run build`           | Cache miss for `build`          | Env invalidates hash          |
| Change an irrelevant env var                                            | `bunx turbo run build`           | Cache hit for `build`           | Task skipped, cache hit shown |
| Change build or type configuration (`next.config.mjs`, `tsconfig.json`) | `bunx turbo run build typecheck` | Cache miss for affected task(s) | Cache miss shown in output    |

## File Organization

### Creating New Components

**Shared components (in packages):**

```
packages/ui/components/[category]/
├── new-component.tsx    # Component implementation
└── index.ts             # Add export to barrel file
```

**App-specific components:**

```
apps/[app-name]/components/[category]/
├── new-component.tsx    # Component implementation
└── index.ts             # Add export to barrel file
```

Always add new components to the relevant `index.ts` barrel export.

### Creating New Features

**App-specific features:**

```
apps/[app-name]/features/[feature-name]/
├── components/
│   ├── index.ts         # Barrel export
│   └── FeatureCard.tsx
├── hooks/
│   └── use-feature.ts
├── types.ts             # Feature-specific types
├── constants.ts         # Feature constants
└── index.ts             # Public API
```

### Creating New API Routes

**In the appropriate app:**

```
apps/[app-name]/app/api/[resource]/
├── route.ts             # GET, POST, etc.
└── [id]/
    └── route.ts         # GET, PATCH, DELETE by ID
```

---

## Component Patterns

### Server vs Client Components

```typescript
// Default: Server Component (no directive needed)
// Use for: Static content, data fetching, SEO

// Client Component (add directive)
"use client";
// Use for: Interactivity, hooks, browser APIs
```

### Loading States

```typescript
// Use Suspense for async components
<Suspense fallback={<Skeleton />}>
  <AsyncComponent />
</Suspense>

// Use loading.tsx for route-level loading
// apps/[app-name]/app/(feature)/page/loading.tsx
```

### Error Handling

```typescript
// API routes: Return proper status codes
if (!user) {
  return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
}

// Client: Use error boundaries or try-catch
try {
  await submitForm(data);
} catch (error) {
  toast.error("Failed to submit");
}
```

---

## Database Conventions

### Supabase Queries

```typescript
// Always check for errors
const { data, error } = await supabase.from("table").select("*");
if (error) throw error;

// Use specific selects (not *)
const { data } = await supabase.from("users").select("id, name, email"); // Only needed fields
```

### TanStack DB Collections

```typescript
// Use existing collections from @/lib/db
import { postsCollection, profilesCollection } from "@/lib/db";

// Use useLiveQuery for reactive data
import { useLiveQuery } from "@tanstack/react-db";
```

---

## Testing Checklist

Before submitting code, verify:

- [ ] **Types pass**: `bun run typecheck` shows no errors
- [ ] **Lint passes**: `bun run lint` shows no errors
- [ ] **Mobile works**: Test on 375px viewport
- [ ] **Desktop works**: Test on 1440px viewport
- [ ] **No console errors**: Check browser dev tools
- [ ] **Loading states**: Skeleton/spinner shows while loading
- [ ] **Error states**: Graceful handling of failures

---

## Common Gotchas

### Next.js route params

Route `params` and `searchParams` are promises, and all three apps run Cache
Components. A top-level `await params` in a page or layout blocks the static
shell. Resolve route props inside a `<Suspense>` boundary and treat every
server `await` as a deliberate Stream, Cache or Block decision. The rules are
in `docs/ai/rules/frontend.md` (Instant Navigation) and the patterns in
`docs/ai/skills/nextjs-app-architecture/SKILL.md`.

### React 19

```typescript
// ref is now a regular prop (no forwardRef needed)
function Input({ ref, ...props }) {
  return <input ref={ref} {...props} />
}
```

### Supabase Auth

```typescript
// Server: Always use createClient from server.ts
import { createClient } from "@/lib/supabase/server";
const supabase = await createClient(); // Async!

// Client: Use client.ts version
import { createClient } from "@/lib/supabase/client";
const supabase = createClient(); // Sync
```

---

## Getting Help

1. **Check docs**: Start with [Architecture overview](../architecture/overview.md) and [Technical decisions](../architecture/technical-decisions.md)
2. **Search codebase**: Look for similar patterns in existing code
3. **Ask questions**: Don't hesitate to ask if stuck

---

## Quick Reference

| Task                | Command                            |
| ------------------- | ---------------------------------- |
| Start dev server    | `bun run dev`                      |
| Type check          | `bun run typecheck`                |
| Lint                | `bun run lint`                     |
| Build               | `bun run build`                    |
| Production E2E gate | `bun run test:e2e:production-gate` |
| Broad local E2E     | `bun run test:e2e`                 |

| Import        | From                                     |
| ------------- | ---------------------------------------- |
| UI components | `@asym/ui/components/shadcn/[component]` |
| Class merging | `@asym/ui/lib/utils` (`cn`)              |
| Features      | `@/features/[feature]`                   |
