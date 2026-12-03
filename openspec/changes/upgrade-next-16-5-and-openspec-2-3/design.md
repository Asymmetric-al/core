## Context

Four apps resolve Next.js. Admin, donor and missionary use the App Router and share packages. Factory Console has its own webpack production command. Core also keeps a searchable copy of the framework docs and version-reviewed agent skills. OpenSpec runs through the Bun wrapper. Its CLI, skill imports, local overlays, generated mirrors and compatibility tests form one release unit.

## Decisions

### Next.js 16.5.0

All four apps and their shared Next.js consumers resolve 16.5.0. The environment loader, ESLint configuration and Playwright adapter match. React and React DOM stay on 19.3.1. The existing Base UI, shadcn/Maia, TanStack, Sentry and Payload integrations stay on their qualified versions. The lockfile includes the new SWC helper and image-optimizer packages required by Next itself.

| Capability                             | Decision for Core                                                                                                                                                                                                                               |
| -------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Turbopack compilation and disk cleanup | Use the framework defaults in the product apps. Keep the factory console's explicit webpack build. The upstream timing figures measure Vercel's apps. Core makes no build-speed claim.                                                          |
| Production bundle reports              | Support a local `--analyze` run through the existing product build scripts, preserving app-specific prebuilds and artifact-only Eve compilation. The report describes the compiled production graph. Exclude it from Turbo build cache outputs. |
| Cross-deployment remote caching        | Core has no production `use cache: remote` functions. Keep the current cache scopes, tenant keys and invalidation. A candidate needs a reusable remote entry, explicit isolation and a hit/invalidation test across two deployments.            |
| Per-link navigation prefetch           | Keep ordinary Partial Prefetching. The apps have no production `navigation()` boundary for an individual link to override. A future high-probability link can be evaluated with the existing production navigation rig.                         |
| Agent-assisted CI upgrades             | Keep the current version-review workflow. Core upgrades also refresh a separately reviewed CLI, exact skill sources, docs and the workspace lockfile. The three product apps already enable local framework upgrade guidance.                   |
| Experimental Go Route Handlers         | Defer. Existing handlers rely on shared TypeScript packages for auth, business logic and data access. No measured Go-specific workload justifies a second runtime and toolchain.                                                                |
| Experimental safe image optimization   | Defer enabling it. Product apps use the Vercel image service, and the factory console has no identified self-hosted image-processing workload to qualify. A trial needs a real self-hosted target and representative media formats.             |

See the [16.5 announcement](https://nextjs.org/blog/next-16-5) and [tagged framework release](https://github.com/vercel/next.js/releases/tag/v16.5.0).

### OpenSpec 2.3.0

Refresh the router and seven curated skills from the release commit verified against npm provenance. Core's existing refresh, overlays and mirrors own the project-local installation. The upgraded CLI supplies instructions before Apply, after completed Apply, before Archive and after completed Archive. It can return an operation payload and a `lifecycleError` together. The agent must inspect the payload before proceeding. The existing strict validation command also checks the configuration.

Apply reconciles the selected task IDs on entry. A partial slice produces a handoff with its outstanding work and leaves whole-change completion pending. Verify can inspect Apply context read-only. Archive checks whole-change acceptance before syncing and reports the resulting disposition afterward. Raw CLI archive bypasses agent actions, so interactive close commands use the curated Archive workflow. Factory admission, accepted-source selection, independent review, merge and deployment retain their existing executable gates. The lifecycle descriptions grant no additional authority. See the [tagged OpenSpec release](https://github.com/Fission-AI/OpenSpec/releases/tag/%40fission-ai%2Fopenspec%402.3.0).

## Validation and rollback

The local donor production build ran with the navigation rig's explicit preview/test flags. The build produced 166 analyzer files. The installed CLI exported 11,954 modules across 58 routes from that saved report. In Chromium the donor worker profile showed its static shell while the giving link remained deferred, then exposed the link after release. The same fixture health endpoint responded successfully in development and production. These checks cover framework behavior with fixture data. Hosted provider behavior and deployment performance require separate evidence.

An isolated Turbo cache replay restored a stale report after a normal build under the old output rules. With the report directory excluded, the replay restored the production build ID and omitted the report. The framework docs mirror matched all 751 pages shipped with the installed package. Development startup also revealed a new upgrade-reminder block written for apps that enable `experimental.agentUpgrade`. The three configured apps now track the installed generator's block.

Resolve exact dependencies with the repository-pinned Bun version and verify a frozen install. Exercise the affected framework command and application surfaces, test the actual CLI instruction payloads and review the generated mirrors. Run strict OpenSpec validation and the delta merger against the existing contract set. Record CI and independent review evidence before handback.

Revert the reviewed change as a unit, including the lockfile, generated docs, immutable skill-source records and corresponding mirrors. The change remains active through review. Archive requires subsequent merge and acceptance evidence.

On Ubuntu 24.04, the frozen install used Bun 1.4.3 and Node 24.22.3. The upgrade and comment-baseline commits selected 104 Vitest files. All passed across two runs (2,323 passing tests, 10 skipped and two TODO). The fast preflight ran all 17 stages. Windows passed the donor production rig and all development-eligible admin and missionary tenant-address cases. Its broad run also exposed cold-worker timeouts and a pre-existing path-separator assertion. Linux covered those cases with the committed configuration.

The first hosted auth-mail run caught a 16.5 change to the development indicator. Its “Compiling…” message and the form confirmation both expose the status role. Recovery, signup and session-cookie tests now require a visible status containing the address-specific confirmation. Chromium reproduced the original ambiguity and verified the new selectors with both live regions present. Two additional unit files cover the auth-mail configuration and workflow paths. [PR #2963](https://github.com/Asymmetric-al/core/pull/2963) records the checks on the reviewed head.
