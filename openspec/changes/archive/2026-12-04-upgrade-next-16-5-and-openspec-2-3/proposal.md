## Why

Core uses Next.js 16.4.5 and OpenSpec 2.2.0. Next.js 16.5 changes Turbopack's build and cache defaults and adds production bundle diagnostics. OpenSpec 2.3 lets a project supply instructions when a workflow reaches a particular stage. Core's factory and interactive workflows both need to preserve the scope of an assigned task and the evidence required to accept an entire change.

## What Changes

- Upgrade the framework, its tooling and the installed-version documentation and agent guidance as a cohort. Assess the new options against the apps and their existing build and navigation contracts.
- Upgrade the exact OpenSpec pin and its reviewed project-local skill cohort. Carry Core's overlays, reference files and provenance through the scoped refresh.
- Use project lifecycle guidance for implementation and archive. Keep review read-only and preserve the factory's executable acceptance controls.

## Impact

The affected capability is `openspec-contract-maintenance`. Next.js consumers include the admin, donor, missionary and factory-console apps and packages that import its APIs. The change requires no product data migration. Reverting the cohort restores the previous dependencies, workflow configuration and matching agent artifacts. Track review in [#2962](https://github.com/Asymmetric-al/core/issues/2962).
