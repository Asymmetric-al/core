# 0001. Offer a Mission Control destination by the check its page makes

Recorded on 2026-12-22 with the FR-67 repair ([AL-2671](https://github.com/Asymmetric-al/core/issues/2671)). This describes existing implementation and ratifies no product intent.

## The page stays the authority

[`navigation`](../../navigation.ts) feeds the sidebar, the profile menu, the
breadcrumb and search. [`tiles`](../../tiles.ts) feeds Home's quick actions,
module list and module count. Each entry carries an `AccessRule` that copies
the check its page's own server read makes. The rule only decides what is
offered. It grants nothing, and the server read still refuses.

- `requiredCapability` copies a capability check.
- `requiredAnyCapability` opens when the session holds one of the listed
  capabilities. Administration uses it because `/settings` only lists other
  pages.
- `roles: ["admin"]` copies `requireTenantAdministrator`, which checks the
  tenant-administrator flag and has no capability of its own.
- No rule means every staff member. Workers has none because its page asks
  only for a staff membership.

`isAccessAllowed` requires every part of a rule that is present.

## A session has two role names

`Role` is `"staff"` or `"admin"`: a staff membership without or with the
tenant-administrator flag. A session never carries its sub-role (finance,
member care and the rest) as a role name. Sub-roles differ by capability, so
a rule that names a sub-role as a role would match nobody.

## A closed module still offers its open pages

When a module's own page is closed to a person, `getNavItemsByRole` offers the
pages inside it that are open, under their own names. Staff who are not
administrators see Workflow runs (`/workflows`) and not Automations, whose
page would refuse them.

## Members is offered to the people who manage members

`/settings/teams` answers every staff member with a read-only list.
Navigation and Home offer it with `people.manage_members`. The
Administration page still lists it for everyone who reaches that page.

## Keep the rules and the gates together

[`mission-control-navigation-gates.test.ts`](../../../../tests/unit/apps/admin/mission-control-navigation-gates.test.ts)
calls each page's mounted route handler for every staff sub-role and compares
the answers with what navigation and Home offer. Change a page's check and its
rule in the same pull request.
