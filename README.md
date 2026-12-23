# Asymmetric.al Core

One connected platform for Christian missions sending organizations: giving,
donor care, missionary support raising and staff operations in a single system
instead of a stack of disconnected tools and spreadsheets.

[![Develop landed](https://github.com/Asymmetric-al/core/actions/workflows/develop-landed.yml/badge.svg?branch=develop)](https://github.com/Asymmetric-al/core/actions/workflows/develop-landed.yml?branch=develop)
[![License: AGPL-3.0-only](https://img.shields.io/badge/license-AGPL--3.0--only-blue.svg)](LICENSE)

![Web Studio in Mission Control, showing page creation tools, recent documents and website content collections](docs/assets/readme/web-studio.png)

<sub>Web Studio · Mission Control's workspace for creating and publishing websites.</sub>

## Why Core exists

A missions organization receives gifts, issues receipts, cares for donors and
keeps missionaries funded. Most do that across a donor database, a payment
processor, an email tool, a website builder and a set of spreadsheets that
staff reconcile by hand. Small teams are left choosing between expensive legacy
software and fragile, patched-together tools.

Core is the software behind [Asym](https://asym.app/): one operating system for
a missions organization's whole operation, from giving, receipts and statements
to donor and missionary relationships, member care, mobilization, support,
events, websites, email, documents, automations and reporting. Organizations
are tenants; staff, missionaries and donors are users within them, and each
sees a role-appropriate view of the same records, so money and people data
stay accurate wherever they appear.

## What is in the repository

- **Mission Control** for staff: CRM, contributions, reports, member care,
  mobilization, support, events, tasks and automations, plus studios for the
  website, email, PDF documents and signatures.
- **Donor portal** for self-service: giving history, recurring gifts, payment
  methods, receipts and ministry updates.
- **Public ministry website** for discovery and giving: CMS pages, legal pages
  and checkout.
- **Missionary workspace** for support raising: donors, ministry updates,
  tasks and analytics.
- **One source of truth.** Asym Postgres owns CRM, giving and operational
  records. Business logic lives in a shared server package, and tenant
  isolation is enforced by server-side checks and by Postgres row-level
  security.
- **Written-down intent.** Accepted product and platform requirements live in
  [`openspec/`](openspec/project.md), and architecture decisions in
  [`docs/adr/`](docs/adr/README.md), so the reasons behind the code are
  reviewable.

## Project status

Core is under active development.

- Maturity varies by module. Some flows work end to end, some screens are
  prototypes or partial implementations, and some capabilities exist only as
  accepted plans.
- `openspec/specs/` records accepted requirements. `openspec/changes/` records
  proposed work, which does not prove that behavior has shipped. The code,
  tests and runtime establish what exists.
- "Give Hope" in screenshots, fixtures and default screens is a demo tenant
  with sample data, not a real organization.

## Screens

<table>
  <tr>
    <td width="33%"><img src="docs/assets/readme/donor-portal.png" alt="Donor portal overview with year-to-date giving, active recurring support and a field update" /></td>
    <td width="33%"><img src="docs/assets/readme/public-website.png" alt="Public ministry website home page for the demo tenant with a Give Now button" /></td>
    <td width="33%"><img src="docs/assets/readme/missionary-updates.png" alt="Missionary Updates page with a ministry update composer and published sample updates" /></td>
  </tr>
  <tr>
    <td align="center">Donor portal</td>
    <td align="center">Public ministry website</td>
    <td align="center">Missionary Updates</td>
  </tr>
</table>

Web Studio and Missionary Updates were captured locally in November 2026;
the updates feed uses demo fixtures. The donor portal and public website images
are cropped from the October 2026
[`browser captures`](docs/qa/core-ui/README.md), made with demo fixtures and
placeholder database endpoints. All screenshots show sample content.

## How it fits together

```mermaid
flowchart LR
  staff([Staff]) --> admin
  missionaries([Missionaries]) --> workspace
  donors([Donors and visitors]) --> donor

  subgraph apps [Next.js apps]
    admin["Mission Control<br/>apps/admin"]
    workspace["Missionary workspace<br/>apps/missionary"]
    donor["Donor portal and public website<br/>apps/donor"]
  end

  subgraph shared [Shared packages]
    api["packages/api<br/>business logic and authorization"]
    auth["packages/auth<br/>sessions"]
    database["packages/database<br/>approved browser data access"]
    email["packages/email"]
    ui["packages/ui<br/>design system"]
  end

  apps --> shared
  api --> postgres[("Supabase Postgres<br/>row-level security")]
  auth --> postgres
  database --> postgres
  api --> providers["Stripe, Inngest"]
  api --> email --> resend["Resend"]
```

Core is a Bun + Turborepo monorepo of Next.js App Router applications:

| App                    | Package                 | Dev port | Surface                                                                                     |
| ---------------------- | ----------------------- | -------: | ------------------------------------------------------------------------------------------- |
| `apps/admin`           | `@asym/admin`           |     3030 | Mission Control: staff operations; also hosts Payload CMS (Web Studio)                      |
| `apps/donor`           | `@asym/donor`           |     3000 | Public ministry website (`app/(public)`) and authenticated donor portal (`app/(dashboard)`) |
| `apps/missionary`      | `@asym/missionary-app`  |     4000 | Missionary workspace                                                                        |
| `apps/factory-console` | `@asym/factory-console` |     3092 | Private operator console for the software factory VM; not a product app                     |

Shared code lives in `packages/*` (`api`, `auth`, `database`, `env`, `ui` and
others), lint and TypeScript configuration in `tooling/*`, operational scripts
in `scripts/*` and the database in `supabase/*`. App route handlers stay thin
and call `packages/api`. The
[architecture overview](docs/guides/architecture/overview.md) maps routes and
data flow.

**Built with:** Next.js 16 (App Router, Cache Components), React 19,
TypeScript, Bun, Turborepo, Supabase (Postgres and auth), Stripe, Payload CMS,
Resend, Inngest, Tailwind CSS 4 with Base UI and shadcn components, TanStack
Query and DB, Sentry, Vitest and Playwright. `package.json` files and
`bun.lock` are the source for exact versions.

## Quick start

### Prerequisites

- Node.js `24.22.3` (`.node-version`; `engines.node` is `>=24.22.3 <25`)
- Bun `1.5.0` (`.bun-version` and `packageManager`)
- Git

Confirm `node --version` and `bun --version` in the active shell, then run
`bun run verify:runtime` before installation.
`bun run verify:node-version` and `bun run verify:bun-version` check the local
toolchain. Apps run on Node through Next.js. Do not use `bun --bun`.

For development in a fresh checkout or linked worktree, run
`bun install --frozen-lockfile`, `bun run verify:workspace-contract` and
`node scripts/agent-hooks/verify-checkout.mjs`. Check the active agent's
edit feedback separately using the [quality rulebook](docs/ai/rules/code-quality.md).

### Try Mission Control without any credentials

```bash
git clone https://github.com/Asymmetric-al/core.git
cd core
bun run setup:mission-control:cloud
bun run dev:mission-control
```

Open `http://localhost:3030`. Setup fills missing or placeholder values in the
gitignored `.env.local` (a placeholder Supabase URL and key,
`E2E_AUTH_BYPASS=true` with `E2E_AUTH_TENANT_ID` set to the seed's demo
organization, CI env defaults) and keeps real values you already set.
It installs with the frozen lockfile and runs `bun run skills:verify`. With the
placeholder Supabase project you see the interface, sample content and empty
states, not live data. An explicit `E2E_AUTH_BYPASS=false` is kept unless you
pass `--force-bypass`.

### Run against a hosted Supabase project

1. Run setup: `bun run setup` (macOS, Linux, Git Bash) or
   `pwsh -File .\scripts\setup.ps1` (Windows; add `-SkipInstall` to skip the
   install). The first run copies `.env.example` to `.env.local`.
2. Set `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_ANON_KEY` in
   `.env.local` and run setup again. Setup then installs dependencies, runs
   `bun run skills:verify` and `bun run setup:verify`. A 401 from
   `setup:verify` means the URL and anon key belong to different projects.
3. Start one app (`bun run dev:donor`, `dev:admin`, `dev:missionary`) or all
   of them (`bun run dev`).

Collaborators can ask a maintainer for the shared development Supabase URL and
anon key. Other variables in `.env.example` (Stripe, demo accounts, Payload and
others) are optional for most work; demo sign-in is described in
[docs/auth/sign-in.md](docs/auth/sign-in.md). Never use the service-role key in
browser code.

The repo-root `.env.local` is the single env source: each app's
`next.config.ts` loads it. `bun run env:link-apps` links it into app
directories only for tools that require app-local env files.

## Verify changes

| Command                          | Use                                                                                             |
| -------------------------------- | ----------------------------------------------------------------------------------------------- |
| `bun run check`                  | Run lint, typecheck, all unit tests and `verify:down-sql-ownership` on a dedicated machine only |
| `bun run format:check`           | Oxfmt check over the repository                                                                 |
| `bun run lint:fast -- <paths>`   | Untyped Oxlint feedback for an edit                                                             |
| `bun run lint`                   | Typed Oxlint followed by the three ESLint checks in parallel                                    |
| `bun run ci:preflight`           | Full profile: mirrors the blocking CI stages (a release push and the factory run it)            |
| `bun run ci:preflight -- --fast` | On push, check changed files and affected workspaces, with full lint for shared policy changes  |
| `bun run ci:preflight -- --full` | Full QA or release checkpoint, including compilation of all apps                                |
| `bun run test:e2e`               | Playwright suite with CI env defaults                                                           |
| `bun run build:<app>`            | Production build of one app (`admin`, `donor`, `missionary`, `factory-console`)                 |

A pull request is ready when the required checks are green on its exact head.
Most pull requests run only the fast checks, and the merge queue runs the whole
suites once before the change lands ([where the long tests run](docs/ci.md#where-the-long-tests-run)),
so local checks are sized by the change (`docs/ai/rules/general.md`, CI gate).

Use `bun run lint:fast -- <paths>` for untyped feedback on selected JS/TS
files. Root `bun run lint` runs typed Oxlint with TSRS and the residual,
Query and UI ESLint bridges. See [Core's Ultracite policy](docs/ai/rules/code-quality.md).

Run `bun run format -- <paths>` to format selected files with Oxfmt. A
whole-repository write requires `bun run format -- .`. Use `bun run format:check`
to check without writing. Both commands use the root configuration.

Husky runs read-only checks on commit. Stage complete files or set aside
unstaged edits to them. Repair behavior-sensitive findings by hand. If you
use `bun run fix -- <paths>` for audited mechanical fixes and formatting,
review the diff, run `bun run typecheck` and affected tests, then stage
again. Husky runs the fast profile
(`bun run ci:preflight -- --fast`) on push; a push that targets `production`
runs `bun run ci:preflight -- --full`. The agent edit hook can format eligible
files and report untyped lint findings. It applies no lint fixes.
CI jobs and branch protection are described in [docs/ci.md](docs/ci.md).

Core does not automatically deploy merges into `develop`. Use an explicit `qa:smoke` preview when a feature is ready to review; the preview compiles on GitHub and uploads prebuilt output to Vercel. Routine PRs keep correctness checks without compiling all three apps. Full compilation remains required for production releases. Existing development URLs serve the last successful deployment until explicitly refreshed. See [CI policy](docs/ci.md#development-deployment-checkpoints-al-1921).

After pulling changes to skills, run `bun run skills:verify`. If it reports
drift, run `bun run skills:sync` and commit the regenerated mirrors.

## Database

`bun run supabase -- <command>` runs the Supabase CLI at the version pinned in
`scripts/supabase-cli.mjs`, using a global CLI only when its version matches.
`bun run db:migrate:local` resets the local database from migrations;
`bun run seed:demo:local` also loads `supabase/seed.sql`. Registering on a
local stack needs its mail catcher, which receives every Auth email; see
[Auth email on a local stack](docs/guides/development/getting-started.md#auth-email-on-a-local-stack).
Hosted databases
migrate only through the Release workflow, which also deploys production; see
[the release job runbook](docs/ops/release-job.md). No command seeds a
hosted database: the hosted seed is retired, and only the release job's
one-off first rebuild seeds one. Read `supabase/AGENTS.md` and
`scripts/AGENTS.md` first.

## Documentation

- [`AGENTS.md`](AGENTS.md): repository rules, authority order and routing to
  scoped `AGENTS.md` files and rulebooks. Start here before changing code,
  whether you are a person or a coding agent.
- [`CONTRIBUTING.md`](CONTRIBUTING.md): branch, pull request and review
  workflow.
- [`docs/README.md`](docs/README.md): documentation index.
- [`docs/guides/architecture/overview.md`](docs/guides/architecture/overview.md):
  routes and data flow.
- [`openspec/`](openspec/project.md): accepted product and platform
  requirements.
- [`docs/ai/rules/frontend.md`](docs/ai/rules/frontend.md) and
  [`packages/ui/AGENTS.md`](packages/ui/AGENTS.md): Cache Components route
  rules (promise `params`, every server `await` a deliberate Stream, Cache or
  Block decision), exact `base-maia` with semantic tokens such as
  `bg-background` rather than `zinc-*` utilities, and shared UI imports from
  `@asym/ui`.
- `docs/ai/rules/*` and `docs/ai/skills/*`: rulebooks and canonical agent
  skills. `.claude/skills` and `.cursor/skills` are generated mirrors, and
  `.agents/skills` holds generated copies plus ecosystem skills that are owned
  there; do not edit a generated copy by hand.

Internal dependencies use `workspace:*`, with one exception: the native PDF
Studio migration intentionally consumes the five vendored Phase 47 React PDF
tarballs under `vendor/react-pdf-packages/*.tgz` until those packages are
published or promoted into this monorepo.

## Contributing and security

Core is public to read and to fork. New issues and pull requests on this
repository are currently restricted to collaborators; see
[`CONTRIBUTING.md`](CONTRIBUTING.md) for the workflow. If you want to help
build it, or your organization wants to follow along, start at
[asym.app](https://asym.app/).

Please report security issues privately through GitHub Security Advisories, as
described in [`SECURITY.md`](SECURITY.md), and not in a public issue.

## License

AGPL-3.0-only; see [`LICENSE`](LICENSE). If you run a modified version for
users over a network, you must offer them the corresponding source. The
license does not grant trademark rights. Third-party attributions are in
[`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md).
