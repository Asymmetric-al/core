import { randomUUID } from "node:crypto";
import type { UUID } from "node:crypto";

import type pg from "pg";

import {
  serializeNavigationForPublish,
  serializePageForPublish,
} from "../../../apps/admin/src/cms/publish-serializer";
import { findPageStarter } from "../../../apps/admin/src/cms/starters";
import { insertRelease } from "../../unit/acceptance/issue-2680/public-admission-fixture";
import type { GivingWorld } from "./guest-giving";
import {
  firstRow,
  HOME_BODY,
  pageBody,
  pageHolding,
  releaseOrigin,
} from "./public-release";
import type { ReleaseExtra } from "./public-release";

export const FRAME_WORDS = {
  alias: "Hill Country Team",
  legalName: "Frames Legal Person",
  workerTitle: "Our work in the hills",
  tagline: "Water for every village",
  story: "We dig wells with local teams.",
  updateTitle: "The well is finished",
  updateText: "Thank you for praying.",
  updateLink: "a link in an update",
  partnersUpdate: "An update partners alone may read",
  projectTitle: "The water project",
  projectFund: "Water fund of Frames Legal Person",
  projectNote: "Wells for three villages.",
  restrictedTitle: "Partners in the north",
  restrictedAlias: "North Field Partners",
  restrictedLegalName: "Restricted Legal Person",
  restrictedUpdate: "A restricted worker's update",
  restrictTitle: "The valley team",
  restrictAlias: "Valley Team",
  orgFund: "Mission Fund",
  orgNote: "Where help is needed most.",
  unboundFund: "Unbound Fund",
  missionariesTitle: "People we have sent",
} as const;

export type FrameWorld = {
  user: UUID;
  tenant: string;
  site: string;
  host: string;
  worker: string;
  restrictedWorker: string;
  restrictWorkerId: string;
  restrictParty: string;
  funds: { project: string; org: string; unbound: string };
  futureHost: string;
  paths: {
    worker: string;
    project: string;
    organization: string;
    futureDomain: string;
    fundButton: string;
    restricted: string;
    restrict: string;
    untouchedStandard: string;
    untouchedMissionary: string;
  };
};

async function frameWorker(
  db: pg.Client,
  tenant: string,
  entity: string,
  person: {
    legalName: string;
    alias: string;
    level: "standard" | "restricted";
  },
) {
  const party = randomUUID();
  const worker = randomUUID();
  await db.query(
    `INSERT INTO public.parties (id, tenant_id, display_name, public_alias, security_level, security_level_source, do_not_publish)
     VALUES ($1, $2, $3, $4, $5, 'manual', false)`,
    [party, tenant, person.legalName, person.alias, person.level],
  );
  await db.query(
    `INSERT INTO public.missionaries (id, tenant_id, party_id, profile_id, legal_entity_id)
     VALUES ($1, $2, $3, null, $4)`,
    [worker, tenant, party, entity],
  );

  return { party, worker };
}

async function frameStories(
  db: pg.Client,
  input: {
    tenant: string;
    user: string;
    worker: string;
    restrictedWorker: string;
  },
) {
  const post = (
    worker: string,
    title: string,
    content: string,
    visibility: string,
    minutesAgo: number,
  ) =>
    db.query(
      `INSERT INTO public.posts
         (id, tenant_id, ministry_assignment_id, title, content, status, visibility,
          review_state, worker_withheld, created_at, updated_at)
       VALUES (gen_random_uuid(), $1, $2, $3, $4, 'published', $5, 'approved', false,
               now() - make_interval(mins => $6), now() - make_interval(mins => $6))`,
      [input.tenant, worker, title, content, visibility, minutesAgo],
    );

  await db.query("BEGIN");

  try {
    await db.query("SET LOCAL session_replication_role = replica");
    await db.query(
      `INSERT INTO public.ministry_profile_revisions
         (tenant_id, ministry_assignment_id, author_user_id, story, tagline, display_name, review_state)
       VALUES ($1, $2, $3, $4, $5, null, 'approved')`,
      [
        input.tenant,
        input.worker,
        input.user,
        FRAME_WORDS.story,
        FRAME_WORDS.tagline,
      ],
    );
    await post(
      input.worker,
      FRAME_WORDS.updateTitle,
      `<p>${FRAME_WORDS.updateText}</p><img src="x" onerror="window.__frameMarkup = 1"><a href="https://example.org">${FRAME_WORDS.updateLink}</a>`,
      "public",
      2,
    );
    await post(
      input.worker,
      FRAME_WORDS.partnersUpdate,
      "For partners.",
      "partners_only",
      1,
    );
    await post(
      input.restrictedWorker,
      FRAME_WORDS.restrictedUpdate,
      "Not for the public.",
      "public",
      1,
    );
    await db.query("COMMIT");
  } catch (error) {
    await db.query("ROLLBACK");
    throw error;
  }
}

export async function seedFrameWorld(
  db: pg.Client,
  giving: GivingWorld,
): Promise<FrameWorld> {
  const tenant = giving.tenants.A;
  const site = giving.sites.siteA;
  const host = giving.hosts.siteA;
  const user = randomUUID();
  const ids = { user, assignment: randomUUID() };

  const entity = firstRow(
    (
      await db.query<{ legal_entity_id: string }>(
        "SELECT legal_entity_id FROM public.funds WHERE id = $1",
        [giving.funds.A1],
      )
    ).rows,
    "funds legal_entity_id",
  ).legal_entity_id;

  await db.query("INSERT INTO auth.users (id, email) VALUES ($1, $2)", [
    user,
    `public-frames-${user.slice(0, 8)}@example.test`,
  ]);

  const shown = await frameWorker(db, tenant, entity, {
    legalName: FRAME_WORDS.legalName,
    alias: FRAME_WORDS.alias,
    level: "standard",
  });

  const restricted = await frameWorker(db, tenant, entity, {
    legalName: FRAME_WORDS.restrictedLegalName,
    alias: FRAME_WORDS.restrictedAlias,
    level: "restricted",
  });

  const restrict = await frameWorker(db, tenant, entity, {
    legalName: "Valley Legal Person",
    alias: FRAME_WORDS.restrictAlias,
    level: "standard",
  });

  await frameStories(db, {
    tenant,
    user,
    worker: shown.worker,
    restrictedWorker: restricted.worker,
  });

  const funds = {
    project: randomUUID(),
    org: randomUUID(),
    unbound: randomUUID(),
  };

  const unboundEntity = randomUUID();
  await db.query(
    `INSERT INTO public.legal_entities (id, tenant_id, name, country_code, currency, legal_name)
     VALUES ($1, $2, 'Entity with no account', 'US', 'usd', 'Entity with no account Inc.')`,
    [unboundEntity, tenant],
  );
  await db.query(
    `INSERT INTO public.funds (id, tenant_id, legal_entity_id, name, missionary_id, fund_kind, public_visibility, public_note)
     VALUES ($1, $2, $3, $4, $5, 'missionary', 'direct_link_only', $6)`,
    [
      funds.project,
      tenant,
      entity,
      FRAME_WORDS.projectFund,
      shown.worker,
      FRAME_WORDS.projectNote,
    ],
  );
  await db.query(
    `INSERT INTO public.funds (id, tenant_id, legal_entity_id, name, fund_kind, public_visibility, public_note)
     VALUES ($1, $2, $3, $4, 'organization', 'listed', $5),
            ($6, $2, $7, $8, 'organization', 'listed', null)`,
    [
      funds.org,
      tenant,
      entity,
      FRAME_WORDS.orgFund,
      FRAME_WORDS.orgNote,
      funds.unbound,
      unboundEntity,
      FRAME_WORDS.unboundFund,
    ],
  );

  const paths = {
    worker: "/frames-worker",
    project: "/frames-project",
    organization: "/frames-ministry",
    futureDomain: "/frames-domain",
    fundButton: "/frames-fund-button",
    restricted: "/frames-restricted-link",
    restrict: "/frames-to-restrict",
    untouchedStandard: "/frames-untouched-standard",
    untouchedMissionary: "/frames-untouched-missionary",
  };

  const page = (path: string, body: unknown, extra: ReleaseExtra = {}) =>
    insertRelease(db, ids, {
      tenant,
      site,
      path,
      kind: "page",
      body,
      ...extra,
    });

  await page("/", {
    ...HOME_BODY,
    blocks: [
      ...HOME_BODY.blocks,
      {
        blockType: "call-to-action",
        headline: "Stand with our workers",
        copy: null,
        buttonLabel: "Give",
        buttonHref: "/#support-our-ministry",
      },
    ],
  });
  await page(
    paths.worker,
    pageBody({
      title: FRAME_WORDS.workerTitle,
      path: paths.worker,
      family: "missionary",
      missionaryId: shown.worker,
      blocks: [],
    }),
    { subject: { kind: "missionary", worker: shown.worker } },
  );
  await page(
    paths.project,
    pageBody({
      title: FRAME_WORDS.projectTitle,
      path: paths.project,
      family: "project",
      fundId: funds.project,
      blocks: [],
    }),
    { subject: { kind: "project", fund: funds.project } },
  );

  const options = {
    ownHosts: new Set([host]),
    sitePagePaths: new Map<string, string>(),
    mediaAltById: new Map<string, string>(),
  };

  const publishUntouched = async (
    key: string,
    path: string,
    input: { title: string; missionaryId?: string; fundId?: string },
    subject?: ReleaseExtra["subject"],
  ) => {
    const starter = findPageStarter(key);

    if (!starter) {
      throw new Error(`Missing ${key} starter`);
    }

    const untouched = serializePageForPublish(
      {
        ...input,
        slug: path.slice(1),
        family: starter.family,
        layout: starter.layout(),
      },
      options,
    );

    await page(path, untouched.body, {
      subject,
      funds: untouched.referencedFundIds,
    });
  };

  await publishUntouched(
    "project",
    paths.organization,
    { title: "Building a school", fundId: funds.org },
    { kind: "project", fund: funds.org },
  );
  await publishUntouched("standard", paths.untouchedStandard, {
    title: "Ways to help",
  });
  await publishUntouched(
    "missionary-giving",
    paths.untouchedMissionary,
    { title: "Serving in the hills", missionaryId: shown.worker },
    { kind: "missionary", worker: shown.worker },
  );

  const futureHost = `future-${user.slice(0, 8)}.localhost`;
  const href = `https://${futureHost}/checkout?fund_id=${funds.org}`;
  const partner = `https://partner.example.org/checkout?fund_id=${funds.org}`;

  const campaign = serializePageForPublish(
    {
      title: "School campaign",
      slug: paths.futureDomain.slice(1),
      family: "standard",
      layout: [
        {
          blockType: "call-to-action",
          headline: "Join us",
          buttonLabel: "School gifts",
          buttonHref: href,
        },
        {
          blockType: "call-to-action",
          headline: "Partner",
          buttonLabel: "Partner gifts",
          buttonHref: partner,
        },
      ],
    },
    options,
  );

  await page(paths.futureDomain, campaign.body, {
    funds: campaign.referencedFundIds,
  });

  const appeal = serializePageForPublish(
    {
      title: "Books for the school",
      slug: paths.fundButton.slice(1),
      family: "standard",
      layout: [
        {
          blockType: "call-to-action",
          headline: "Every child reads",
          buttonLabel: "Give books",
          buttonHref: `/checkout?fund_id=${funds.org}`,
        },
      ],
    },
    options,
  );

  await page(paths.fundButton, appeal.body, {
    funds: appeal.referencedFundIds,
  });

  const menu = serializeNavigationForPublish(
    {
      label: "Main",
      items: [
        { label: "School menu", href },
        { label: "Partner menu", href: partner },
        {
          label: "Giving menu",
          href: `https://${host}/#support-our-ministry`,
        },
      ],
    },
    options.sitePagePaths,
    undefined,
    options.ownHosts,
  );

  await insertRelease(db, ids, {
    tenant,
    site,
    path: null,
    kind: "navigation",
    body: JSON.parse(
      JSON.stringify(menu.body).replace(
        `https://${host}/`,
        `${releaseOrigin(host)}/`,
      ),
    ),
    funds: menu.referencedFundIds,
  });

  await page(
    paths.restricted,
    pageBody({
      title: FRAME_WORDS.restrictedTitle,
      path: paths.restricted,
      family: "missionary",
      missionaryId: restricted.worker,
      blocks: [],
    }),
    {
      reach: "link_only",
      subject: { kind: "missionary", worker: restricted.worker },
    },
  );
  await page(
    paths.restrict,
    pageBody({
      title: FRAME_WORDS.restrictTitle,
      path: paths.restrict,
      family: "missionary",
      missionaryId: restrict.worker,
      blocks: [],
    }),
    { subject: { kind: "missionary", worker: restrict.worker } },
  );

  return {
    user,
    tenant,
    site,
    host,
    worker: shown.worker,
    restrictedWorker: restricted.worker,
    restrictWorkerId: restrict.worker,
    restrictParty: restrict.party,
    funds,
    futureHost,
    paths,
  };
}

export async function publishMissionaries(
  db: pg.Client,
  world: FrameWorld,
  reach: "listed" | "link_only",
) {
  const path = "/missionaries";

  await insertRelease(
    db,
    { user: world.user, assignment: randomUUID() },
    {
      ...(await pageHolding(db, world, path)),
      tenant: world.tenant,
      site: world.site,
      path,
      kind: "page",
      reach,
      body: pageBody({
        title: FRAME_WORDS.missionariesTitle,
        path,
        blocks: [],
      }),
    },
  );
}

export async function checkoutTakes(
  db: pg.Client,
  host: string,
  targets: ({ fund_id: string } | { missionary_id: string })[],
) {
  await db.query("BEGIN");

  try {
    await db.query("SET LOCAL ROLE anon");

    const { rows } = await db.query(
      "SELECT 1 FROM public.checkout_giving_config($1, $2::jsonb, 'website', NULL)",
      [host, JSON.stringify(targets)],
    );

    return rows.length === 1;
  } finally {
    await db.query("ROLLBACK");
  }
}

export async function closeFund(
  db: pg.Client,
  world: FrameWorld,
  fund: string,
) {
  await db.query(
    "UPDATE public.funds SET is_active = false WHERE tenant_id = $1 AND id = $2",
    [world.tenant, fund],
  );
}

export async function restrictFrameWorker(db: pg.Client, world: FrameWorld) {
  await db.query(
    "UPDATE public.parties SET security_level = 'restricted' WHERE tenant_id = $1 AND id = $2",
    [world.tenant, world.restrictParty],
  );
}
