# 0011. WP5 drop safety: resolve a bare retired column against the catalog, and rehearse the Release 12 drop against every routine

**Status:** Recorded on 2026-12-10 with AL-2671 (test-signal lane T-A4, from
the test-signal audit of 10 December, row A-4). Source comments are banned
since AL-2676 ([#2751](https://github.com/Asymmetric-al/core/issues/2751)),
so the reasons that record D-18 of the implementation record would have put in
each frozen file are written here and in each edited test's title. It
describes the code as it is and ratifies no product intent. Accepted platform
intent is in [`docs/adr/`](../../../docs/adr/README.md).

## Context

Release 12's contract drops `profiles.role`, `profiles.tenant_id`,
`donors.profile_id` and `missionaries.profile_id` without CASCADE. Postgres
records no dependency from a PL/pgSQL body, or from a SQL body that is not
`BEGIN ATOMIC`, on the columns it reads, so such a reader survives the drop and
fails only when it runs, with 42703. Two checks stand in for that missing
dependency: `scripts/verify/wp5-column-references.mjs` (the scanner), which
`tests/unit/scripts/wp5-column-references.test.ts` runs over the repository,
and `tests/unit/acceptance/issue-2678/wp5-expand-drop-readiness.realstack.acceptance.test.ts`,
which runs the scanner over every live routine body and rehearses the drop.

The audit's probe s10 added
`PERFORM 1 FROM public.donors d JOIN public.parties pt ON pt.id = d.party_id WHERE profile_id = p_user_id;`
to `private.login_party`, which every claim redemption calls. Both checks
passed: the scanner reported a bare retired column only in a statement that
named no table but the retired ones, the live scan read four schemas, and the
rehearsal exercised five paths, none of which reaches `login_party`. Probe
A4-P8 put the same read after the function's own query, on the same line.

## Decisions

1. **A bare column resolves as Postgres resolves it.** `bareFindings` walks a
   statement's query levels from the innermost out and stops at the first
   level holding a relation that carries the column. If a retired table there
   carries it, the statement reads the retired column; if another relation
   there carries it too, the statement fails today as ambiguous (42702), and
   the drop would silently make it read the other table's column. Both are
   reported. Lookup continues past a query level whose relations cannot establish ownership. `owns` answers from `options.columns`, the catalog's column
   sets that `scanText` takes as `{ table: [column, ...] }` or a `Map`; without
   them it answers for the retired tables from the scanner's own lists and
   continues past unknown relations. The live catalog distinguishes qualified tables and keeps only columns common to all candidates for an unqualified table name. The realstack suite passes
   the catalog (`pg_class` kinds `r`, `p`, `v`, `m` and `f`); the repository
   scan has none. A qualified `name.column` resolves the same way: an alias,
   a derived table or a table name is bound at the query level of its `FROM`
   item, and a reference takes the binding at the nearest level that binds
   its name, so an inner `d` or an inner CTE named `donors` shadows only
   inside its own subquery (review threads 4879256073 and 4879256110). A CTE
   is visible in the level that holds its `WITH` and the levels nested in
   it, for bare columns, qualified ones and the `SELECT *` of a derived
   table or CTE alike, and only after the bracket that closes its body:
   later siblings and the main query see it, while its own body and earlier
   siblings read the base table of that name, so
   `WITH donors AS (SELECT * FROM donors)` reads `public.donors` inside
   (review thread 4883899948). Every CTE of a `WITH RECURSIVE` is visible
   across the whole level, its own body included. An unqualified FROM item
   that names a CTE in scope is bound to that CTE, under its name or its
   alias, whatever the CTE is called (review thread 4883899935). A name
   that no enclosing level binds is checked against every binding in the
   statement except a sibling set operand, which errs toward a finding.
   Each operand of `UNION`, `INTERSECT` and `EXCEPT` has its own bindings.
   The enclosing query and its `WITH` remain visible to all operands.
   A derived table in one operand therefore cannot claim a correlated
   field in another. The scanner uses the same named sources for comma
   joins, explicit joins and projected stars. SQL whitespace and comments
   may surround a qualifier's dot.
2. **What is not a read, and nothing is blanked that was not checked.** A
   routine's header (its arguments, return type and options) belongs to no
   statement and is blanked; a row-typed argument is recorded as a row
   variable. An insert's column list, its `ON CONFLICT` target and the
   targets of an `UPDATE … SET` or `ON CONFLICT … DO UPDATE SET` name the
   written table's columns, which no FROM item resolves, so the bare-column
   check reads the statement with them blanked. One parser, `writeHeads`,
   reads each write head and gives both the clauses the write check reads
   and the names the blanking hides, so a name is blanked only in a
   statement whose head the write check itself resolved; a head it cannot
   read stays visible to the bare-column check, which can over-report and
   never miss. The blanking had a pattern of its own that took `UPDATE ONLY`
   while the write check did not, so
   `UPDATE ONLY public.donors SET profile_id = NULL` went unreported (review
   thread 4880663726). A head is the keyword, a relation in each form Postgres 17 accepts (`ONLY t`,
   `ONLY (t)`, `t *`, whitespace or a comment around the dot, any case, a
   quoted name the scanner dequotes) and an alias with or without `AS`; the
   same relation pattern binds the read heads `FROM`, `JOIN`, `UPDATE`,
   `INTO` and `USING`. Postgres rejects `ONLY t *`, `INSERT INTO t d`,
   `INSERT INTO ONLY t` and `INSERT INTO t *`; the scanner reads the first
   all the same. The write check counts each retired column of the insert
   list and of each `SET` clause, in any case, once. An `ON CONFLICT` target
   and a `DO UPDATE SET` belong to the nearest `INSERT INTO` before them in
   the statement and are read and blanked only when that head resolved: the
   target is reported as `sql-column` (review thread 4879256088), and the
   `DO UPDATE SET` columns join the insert's own `uses`. A bracketed query
   after the table (`INSERT INTO t (SELECT …)`) is no column list, and a
   `name =` inside a bracket of a `SET` value is no target. A bare read of
   the table a statement writes is reported wherever it stands outside the
   blanked targets, in a `SET` value too. It was left to the write check
   inside the clause that check read, so
   `email = (SELECT role FROM public.profiles LIMIT 1)` in the seed's pinned
   upsert rode the pin (review thread 4883899958), and before that across
   the whole statement, so a `WHERE role = …` beside a pinned write of
   `profiles.role` rode it too. The write check still counts every retired
   name in the clause, so an `EXCLUDED.role` value keeps its `sql-write`.
   Inside `ON CONFLICT DO UPDATE` the insert target supplies the proposed
   row. Each retired field read from `EXCLUDED` adds a separate ordered use
   to that write, including repeats. The use identifies the destination
   column, an unclassified assignment expression or the conflict predicate.
   Changing `first_name` to read `EXCLUDED.role` therefore invalidates the
   pin even if the same insert already writes `role` (decision 14).
   The write check does not read `MERGE`: its `UPDATE SET` and `INSERT (…)`
   stay visible, and the bare-column check reports them as `sql-column`. The
   same targets on a table that keeps the column are no finding. In
   application code only string and template literals hold SQL: their
   contents are kept, each delimiter ends a statement, and template
   interpolations are blanked. The scanner masks SQL line and nested
   block comments inside each literal before resolving its names. It
   keeps source offsets and isolates each literal so an unmatched SQL
   quote in an unrelated string cannot hide the next query.
3. **Rows and dynamic SQL are read too.** A PL/pgSQL row variable, meaning a
   `%ROWTYPE` or table-typed declaration, a record filled by `SELECT *`,
   `RETURNING *` or `alias.*` from a retired table, or a row-typed argument,
   reads a retired column through `name.column`, which no FROM item resolves.
   It is reported as `row-variable`. A record filled from a column list
   carries only the names that list gives, so a field aliased `AS profile_id`
   from another table's value is not a read, and neither is a target such as
   `INTO NEW.author_user_id`. The statement an `EXECUTE` runs, as far as
   literals spell it (rebuilt by the evaluator of decision 12), is
   scanned as SQL and reported as `dynamic-sql`.
4. **`scripts/cms/verify-local.mjs` no longer reads `profiles.role`.** Its
   seed query's `profile` CTE (line 251) selected `profiles.role` and then
   read only the email. The bare-column rule found it, and the first fix put
   the script on the Release 12 retirement list. By the ruling of 11 Dec the
   select lost `role` and the script left the list in one commit, so no
   change can drop the column while the script still names it. The `role`
   at line 258 is `authz.memberships.role`, which stays. A unit case scans
   the script and finds nothing.
5. **The live-reader scan reads every schema and both languages.** It reads
   every `sql` and `plpgsql` function and procedure outside `pg_catalog`,
   `information_schema` and the toast and temporary schemas, except those an
   extension owns, and
   asserts that `authz`, `document_cutover`, `platform`, `private`, `public`
   and `tenant_guard` are among the schemas read.
6. **The retired set is matched by exact signature.** `RETIRED_FOR_CONTRACT_DROP`
   holds the 16 signatures as `schema.name(argument types)`. It held schema
   and name, so a retired function whose live signature changed stayed
   outside the live scan, while the contract's `DROP FUNCTION`, which names
   the signature, would miss it. The suite also asserts that each of the 16
   signatures exists, so a changed signature fails it while the new one is
   scanned as live, and that nothing outside them depends on or calls one.
   A caller is a surviving routine body that names a retired routine,
   schema-qualified or bare, quoted or not, in any case, with whitespace or
   comments before the bracket, with an argument count the retired signature
   accepts (its arguments, less those with defaults, up to all of them),
   counting only commas outside nested brackets, square brackets and strings; a
   name match rejected a caller of a safe overload such as
   `public.missionary_directory(boolean)`. What stays ambiguous: an overload of
   a retired name with the same argument count and other types is still
   counted as a caller. The caller check also reads literal SQL and rebuilt constant commands. Decision 12 covers commands that depend on runtime values. The case plants its safe overload only when the
   catalog lacks it, and runs twice, the second time after the review's own
   overload and caller, so a catalog that already holds them passes.
7. **The column dependents are listed.** `COLUMN_DEPENDENTS` is every object
   `pg_depend` records against one of the four columns: their own keys,
   constraints, indexes and default, which go with the column in a drop
   without CASCADE. A new view, policy, trigger, routine or foreign key on one
   of them would refuse the drop, and changes the list.
8. **PLAN:1013's foreign-key half is pinned as unmet.** PLAN:1013 asks that no
   column named `missionary_id` point at `profiles`. Five still do (`donors`,
   `follower_requests`, `follows`, `missionary_tasks` and `posts`); they move
   to the assignment in their own expand and contract (B11, Release 13).
   `PROFILE_KEYED_MISSIONARY_IDS` lists them, and the list may only shrink:
   the case fails on a key outside it, not on one of the five that has gone,
   also when it went before the case ran: the case removes `posts`' key only
   if it is there, and runs again after the review's removal.
9. **The rehearsal drops what Release 12 drops, then runs what survives.** In
   one rolled-back transaction it plants a hidden SQL reader, drops the 16
   signatures and then the four columns with `RESTRICT`, and recompiles every
   `LANGUAGE sql` routine server-side with `check_function_bodies` on. The
   planted reader must be the only one that fails, and with 42703. It then
   runs the five paths it already ran and a claim redemption, the path through
   `private.login_party` that probe s10 broke.
10. **G7: a migrate job without its database fails.** The file opens with
    `it.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies its database", …)`.
    Without it, a migrate job whose `TENANT_GUARD_IT_ADMIN_DATABASE_URL` was
    missing skipped all ten cases and passed.

The review of T-A4 (11 December) planted four readers that passed every case
and raised 42703 after the drop: a quoted column, a composite field and SQL
built from a variable, each on the `profile_backfill` branch of
`private.login_party`, and a `DELETE` trigger on `donors` reading
`OLD."profile_id"`. Decisions 11 to 13 answer it.

11. **No static PL/pgSQL check runs in CI, so the gate reads every spelling.**
    The `plpgsql_check` extension checks every PL/pgSQL statement in every
    branch. CI's migrate database is
    `ghcr.io/asymmetric-al/core-ci-postgres:17.11-alpine`, a mirror of the
    official `postgres:17.11-alpine` image (`.github/ci-images.json`), and
    none of that image's 59 extension control files is `plpgsql_check`. The
    local Supabase image (`public.ecr.aws/supabase/postgres:17.11.0.004`)
    carries version 2.8. Using it in CI would need another image, so the gate
    does the next best. The scanner dequotes an all-lower-case quoted
    identifier in place (`"profile_id"`, `"public"."donors"`); it reads a
    field of a composite value (`(x.donor).profile_id`,
    `(v_worker)."profile_id"`) through a row variable, a FROM binding or a
    projection such as `d AS donor`, and counts one it cannot resolve against
    every table that drops a column of that name, except `tenant_id`, which
    every kept table has; and it reads `NEW` and `OLD` quoted or in
    parentheses. A mixed-case quoted name is another column and is left alone.
12. **SQL built from values is pinned, not proved.** One evaluator,
    `sqlExpression`, both classifies an `EXECUTE` and rebuilds the text the
    scanner reads, so the two cannot disagree (review thread 4879256136). It
    joins literals as Postgres does: operands of `||` with nothing added
    (the scanner once added a space, so `'… pro' || 'file_id …'` read as
    `pro file_id` and was still called constant), two literals separated by
    a line break, escape, Unicode and dollar-quoted literals, decimal numbers, unmodified text casts, and
    `format`, `concat`, `concat_ws`, `quote_ident`, `quote_literal` and
    `quote_nullable` of those. A site is constant only when the evaluator
    rebuilds the whole statement; a NULL operand, a `format()` with too few
    arguments or an unknown specifier, a row of literals, or any name, call
    or operator it does not know makes it built. A part it cannot rebuild
    still lends its literals to the text, so a built site is read as far as
    literals go. The `EXECUTE` expression ends at the first `;` outside
    strings and brackets, also right after a word, and at `INTO`, `USING` or
    `LOOP`. The scan and the pin check find the sites in one pass over the
    whole text, through one function, `executeSites`. The enclosing
    statement distinguishes trigger calls and permission clauses from a
    dynamic command whose operand is named `procedure` or `function`.
    Each continuation of an escape string is decoded separately. A digit
    in a later piece cannot extend an octal or hexadecimal escape in the
    previous one. An undecodable piece makes the command nonconstant.
    The scan cut the text
    into statements at every `;` first, inside strings too, so
    `EXECUTE format('SELECT 1; SELECT %I FROM %I', 'profile_id', 'donors')`
    was called constant while its scan read only `format('SELECT 1`, and a
    dollar-quoted or `E''` literal holding a `;` was cut the same way
    (piece 3, item 7). The rebuilt statement has its comments blanked
    before it is read, so a `;` in a `--` comment inside the literal does
    not cut it either. Statements are now cut at a `;` outside
    single-quoted strings, so a qualified read or a `SET` target after
    `'a;b'` stays in its statement. Over the 1,191 routines of the migrated database this changes no
    site's class: the two below stay the only built ones. A built
    `EXECUTE` is built from values and no scan can read it. The realstack
    suite lists every surviving routine with a built `EXECUTE` and compares
    the list with
    `DYNAMIC_SQL_ROUTINES`, which gives a reason for each of the two today,
    `document_cutover.table_census(text)` and
    `public.crm_donor_text_page(uuid, text, boolean, integer)`. A new one fails
    the suite until a person has read it and written its reason. Each pin
    also holds the `md5` of what was read: `prosrc`, the argument types,
    names and modes, `prosecdef` and `proconfig`, text Postgres stores as
    written, not `pg_get_functiondef`, whose layout is the server's. A pinned
    routine that changes, such as `crm_donor_text_page` with its guard widened
    to `profile_id`, fails until a person reads it again and updates the
    digest and the reason; the message names the routine.
13. **The rehearsal runs what survives, before and after the drop.** Inside
    its one rolled-back transaction, before the drop and again after it, it
    calls every surviving `sql` or `plpgsql` function that is not a trigger,
    variadic or polymorphic, with typed NULL arguments, inside a
    subtransaction that a sentinel error always rolls back; it calls
    `private.login_party` for every account in `account_links` and
    `authz.memberships`, inside that account's organization, so the
    `profile_backfill` branch runs for every backfilled account (the fixture
    alone has six); and it deletes a fixture row and a fresh row on each of
    `donors`, `missionaries` and `profiles`, each inside a savepoint it
    rolls back; a delete counts as a success only when it removed exactly one
    row before the rollback, and a delete of an id that matches none reads
    `0 rows`. What is compared is how each step ends, not what it returns: a
    NULL call completes or raises the same SQLSTATE as before the drop (its
    result is discarded), a delete removes its one row or raises the same
    SQLSTATE, and only `login_party` is compared by its result, the Party it
    returns for each account. Each must match the run before the drop, except
    four planted readers': a reader built from a value on the NULL path, the SQL
    reader, a wrapper of `login_party` that reads on its `profile_backfill`
    branch, and a `DELETE` trigger reading `OLD."profile_id"` on one planted
    row. The profiles fixture row is the staff login, which no
    `donors.profile_id` names: deleting a login one names fails with 23503
    only while that column's key exists.

14. **A retirement entry pins each reference it allows.** An entry of
    `RELEASE_12_RETIREMENT_LIST` lists its references, each a kind, a table
    and the trimmed text of the line the finding sits on, and `evaluate`
    matches findings to them one for one. A finding that no reference matches
    is unallowed, so a new read in an allowed file fails, also on a line that
    already held one, since that line's text changes. A pinned reference with
    no finding is stale. Removing a read or the last use of a kind such as
    `fk-hint` fails the check until the entry is trimmed. Earlier entries
    allowed any finding of the listed kinds in a file. A `chain` or
    `sql-write` finding covers a whole multi-line chain or insert. Checking
    only the pinned line missed changes elsewhere in the chain, such as
    adding `.order("profile_id")` after `.eq("profile_id", auth.profileId)`
    (review thread 4879256150). A chain's `uses` lists `method:column` in
    call order for every operation that names a retired column. A write's
    `uses` lists each retired column written by an insert's column list,
    its `DO UPDATE SET` or an update's `SET` once, in order (decision 2).
    A reference pins its `uses` too, so one more operation fails while the
    same chain moved or re-wrapped stays allowed. Retiring the GraphQL
    handler removed both of its chains, and retiring the demo-user cleanup
    (AL-2671, FR-32) removed the three chains of `cleanup-demo-users.ts`. Seven
    pins are writes in `supabase/seed.sql`. Two are in
    `scripts/db/move-donor-accounts.mjs` (AL-2671, FR-87), which keeps
    `donors.profile_id` on the login that holds a moved account while the column
    exists: one write, and the comparison in its `WHERE`. That comparison is a
    `sql-column` finding, which names one column on one line and has no `uses`.
    Within the seven seed pins, each of the two profiles upserts reads
    `EXCLUDED.role` and `EXCLUDED.tenant_id` into the corresponding fields.
    The pin records these four uses separately from the column names.
    Other kinds report each read where it stands, so a new read is a new
    finding.

15. **A name resolves in its own query first.** Before the catalog, a name
    resolves to the statement's own CTE (an unqualified reference to a CTE
    name) or derived table (a subquery in FROM or JOIN with an alias). Such a
    relation carries the names its select list gives; through `*` or
    `alias.*` it carries a retired column of the table it selects from, and
    a read of that column through it is reported against that table. A CTE
    named `donors` that projects `account_links.user_id AS profile_id` is
    therefore not a read of `donors.profile_id`, while
    `WITH donors AS (SELECT * FROM public.donors) SELECT d.profile_id FROM donors AS d`
    is. A schema-qualified source and a write target refer to physical
    tables. For example, `UPDATE donors d ... FROM donors src` can update
    the table while reading a same-named CTE as `src`. A `TABLE` operand
    can reference a CTE. Its lookup waits until all declarations have
    been registered and uses the operand's position, so local declarations
    and forward references under `WITH RECURSIVE` resolve in scope.
    A star may carry a schema. An outer star such as `SELECT d.*` in a
    lateral subquery takes the nearest enclosing named source for `d`,
    including a source that opens a parenthesised join. A sibling's alias
    cannot take its place. A star with no visible named source reports
    every retired table that carries the column except `tenant_id`
    (decision 11). A bracket is a query level when it opens with `SELECT`,
    `TABLE`, `WITH`, `VALUES`, `INSERT`, `UPDATE`, `DELETE` or `MERGE`, or with a
    bracketed query that the closing bracket, a set operator, `ORDER`,
    `LIMIT`, `OFFSET`, `FETCH` or `FOR` follows; a quoted `"order"` or other
    such word there is an alias, not a keyword. So a parenthesised join
    after FROM or JOIN, also one that a subquery opens, is no level of its
    own: its tables and their aliases bind at the level that holds it, as a
    plain join's do, and a star over a join of two retired tables answers
    both. A subquery that opens a parenthesised join is not bound as a
    derived table, so a column only it carries is not seen, by its alias or
    bare, and neither is a read through an alias given to a whole
    parenthesised join. The same walk classifies and collects the
    projection of each operand, starting after its own leading `WITH`.
    It retains offsets through nested parentheses. A plain query must
    supply a `SELECT` or `VALUES` branch for every operand. Other bodies
    follow decision 18. A parenthesised operand of `UNION`,
    `INTERSECT` or `EXCEPT` is read as the branches inside it, so
    `FROM ((SELECT * FROM public.donors) UNION ALL (SELECT …)) x` carries
    `donors.profile_id`. The first branch names the columns; a star in any
    branch is looked up by name, since the scanner does not pair a later
    branch's columns with the first branch's by position (confirmation of
    the fourth piece: 5e, 5f, S3, S4 and P1). Each such relation answers a
    column with one lookup that gives the retired table and ownership
    together, and keeps the answer per column. It asked the relation below
    it twice, once for each, so a chain of CTEs each `SELECT *` from the last
    took lookups that doubled per level: 262,142 for 16 levels, now 17, one
    per relation (review thread 4879256117; `countProjectionLookups` counts
    them). A lookup that reaches itself again, a CTE that selects `*` from
    itself, answers unknown instead of running out of stack.

16. **The scan no longer rescans a file for each `DECLARE` or each write,
    and reads only files that name a retired column.** The review measured a repository scan of 62.5 s and
    121.8 s against a 60 s limit. Two rescans made a file's cost grow with
    the square of its length: each `DECLARE` searched forward for its `BEGIN`,
    and each statement searched the whole write list. `DECLARE` and `BEGIN`
    are now paired in one pass; the writes are grouped by the statement
    that holds them, line
    numbers come from a binary search over line starts, and the statement
    holding an offset is found by binary search. A unit case scans a body four
    times longer and fails at eight times the time; the old scanner took
    twelve times or more. That case bounds those two rescans, not every
    text, since it repeats separate statements: within one statement the
    list of bindings of an alias is copied each time a FROM item binds that
    alias again, and each binding finds its query level among all of the
    statement's subqueries, so a statement holding many subqueries side by
    side that reuse an alias grows faster than its length (review thread
    4883899982). One statement holding 250, 500, 1,000 and
    2,000 sibling subqueries took 80, 170, 699 and 2,727 ms, while the same
    subqueries as separate statements took 21, 19, 44 and 74 ms, on the
    development machine under load. The repository's own statements are
    inside the measured repository scan below. Before reading, `git grep -i` lists the files that name
    `profile_id`, `role` or `tenant_id`, or hold a `U&"` identifier; a non-SQL
    file outside that list is not read, since every non-SQL rule needs one of
    those names, in any case, in its text, or in a `U&""` identifier that the
    scanner decodes first (review thread 4883899968: a tracked file that
    spelled the column only as `U&"prof\0069le_id"` was never read). Every
    `.sql` file is still read. Both Git commands use the selected checkout's
    index and worktree even if the caller inherited another checkout's
    environment. The full scan and the filtered
    scan gave the same 13 findings from 2,920 files, of which 748 were read,
    and the same 12 once decision 4 took one away. These measurements
    predate the removal of the two chains in decision 14. On the development
    machine, the old scanner took 109.6 s on the first scan of a fresh
    worktree and 6.4 s warm. The new one took 63.1 s and 2.7 s. The
    repository case's limit is 180 s, about three times the measured
    first scan.

17. **The rehearsal locks the three tables, so these files run one at a
    time.** `DROP_LEGACY_COLUMNS` takes an `ACCESS EXCLUSIVE` lock on
    `profiles`, `donors` and `missionaries` and holds it until the rehearsal
    rolls back, seconds later; the foreign-key case's `DROP CONSTRAINT` holds
    the same lock on `posts` and on `profiles`, the table that key references.
    While they are held, any other session that touches those tables waits
    on them, and can deadlock against the rehearsal's own `DELETE` passes.
    The file is safe only because `.github/workflows/ci-integration.yml:270`
    runs the program suites one file at a time:
    `run: bun x vitest run --no-file-parallelism tests/unit/acceptance/issue-267[5-9]/*.realstack.acceptance.test.ts`.
    Before that job runs files in parallel, or before another suite runs
    beside this file against the same database, this file needs a database
    of its own.

18. **The scanner fails closed when it classifies SQL text, proves column ownership or excludes a caller.** An uncertain dependency produces a column finding, a dynamic command requiring a reviewed digest, or an unknown arity accepted by the caller check. These decisions apply at the following sites.

    | Decision                                | Evidence required                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
    | --------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
    | Decode a literal                        | PostgreSQL escape-string octal, hexadecimal, Unicode and single-character escapes, Unicode literals and quoted names with their optional `UESCAPE`, and newline continuations use the same lexer. A plain string preserves backslashes under conforming strings. An ambiguous setting or undecoded escape requires review.                                                                                                                                                                                            |
    | Reconstruct an executable command       | Every operand, cast and format argument must be understood, including unused arguments. A nonconstant nested command also requires a pin.                                                                                                                                                                                                                                                                                                                                                                             |
    | Exclude a retired caller                | The shared lexer masks comments, quoted identifiers and complete strings before counting an argument list. The checker walks literal contents and rebuilt commands separately and checks the routine's string mode. Open or mismatched delimiters give unknown arity.                                                                                                                                                                                                                                                 |
    | Bind a projected name                   | A complete derived-table or CTE alias list replaces its projection names. The first set-operation branch names the output; a parenthesised operand is a branch, and a star in any branch is read by name. A partial list, an unknown star expansion, an unproved `VALUES` width or a set-returning source cannot end correlated lookup. A complete alias list on a literal `VALUES` row of proven width can establish ownership.                                                                                      |
    | Preserve the source of a renamed column | An alias list on a retired base relation, a renamed star projection that can contain retired columns, or an alias list on a CTE reference whose projection can carry a retired column, raises a finding even when the subsequent read uses a new name.                                                                                                                                                                                                                                                                |
    | Establish catalog ownership             | The live query separates schemas. Lookup uses the qualified relation where available. An unknown or renamed relation cannot claim its old column merely because another table carries it.                                                                                                                                                                                                                                                                                                                             |
    | Resolve a row field in scope            | A relation alias can shadow a PL/pgSQL row variable only at an enclosing query level. A CTE body and a derived table cannot use their own output to explain away a correlated read.                                                                                                                                                                                                                                                                                                                                   |
    | Read a body without a select list       | A single `TABLE t` resolves its source at the operand. `INSERT INTO t` and `DELETE FROM t` without `USING` use the physical target even when a CTE has the same name. `UPDATE` considers the target and its `FROM` sources. A kept source can stay silent. `MERGE`, `DELETE … USING`, a set with an unread operand (including `TABLE`) and unclassified bodies report every retired owner of the requested column, including `tenant_id`. A column alias list reports the possible source columns at the declaration. |

    On `ae540ae844`, all three review routines together survived the full rehearsal (11 passed, one migrate-job guard skipped). The escaped command had zero findings and a constant site, the seven-argument call returned `[8]`, and the derived read had zero findings with or without catalog columns. The same derived read also had zero findings on `6eeb54cac`.

19. **A chain is read through the constants it passes (AL-2678, 2 January 2027).** Product code
    holds its column lists in constants (`PROFILE_SELECT`, `DONOR_FLAGS`), and
    the chain check read only the literals inside the chain, so
    `.select(COLUMNS)` with `const COLUMNS = "id, role"` on `profiles` passed.
    The first argument of each call now resolves through the file's own
    `const` declarations: a bare name, an alias of another constant, every
    declarator in a multi-binding `const` statement, a name inside a template,
    and a constant built from another. This covers select lists, filter columns
    and written rows. A shorthand key (`{ role }`) in a row literal or in any
    row of an array write (`[{ phone }, { role }]`) is a write too, inspected
    only at top level so nested objects (`{ settings: { role } }`) are not
    misreported. Only the first argument resolves through constants, so options
    in later arguments (such as `upsert(row, { onConflict: COL })`) are read
    only when written inline as a literal. Two constants of one name in a file
    are both read, which errs toward a finding.
    The repository had no such read when the check learned to see them. The
    hand-written `Profile`, `Donor` and `Missionary` types and the browser row
    schemas lost the four columns in the same change, and
    `packages/database/tests/retired-columns.types.ts` keeps the types without
    them.

## What the gate proves, and what it cannot

On the catalog it runs against, the gate proves that:

- no surviving routine body or trigger function names a dropped column in a
  spelling the scanner reads, on any branch, and no surviving routine calls a
  retired signature;
- the drop succeeds without CASCADE, since nothing else depends on the four
  columns or the 16 signatures;
- every `LANGUAGE sql` routine still compiles; every callable routine
  completes a NULL call, or raises the same SQLSTATE, as it did (its result
  is not compared); `login_party` returns the same Party for every account; a
  `DELETE` on each of the three tables removes its one row, or raises the same
  SQLSTATE, as it did; and the named flows still work.

It cannot prove that:

- a PL/pgSQL statement it neither reads as a reader nor runs is safe. One in a
  form the scanner does not read, on a branch that no NULL call, account or
  `DELETE` reaches, fails only when it runs (`plpgsql_check` in CI would
  close this);
- SQL built from values is safe. For `EXECUTE v_sql`, the operator sees the routine in the dynamic pin failure. Undecoded high-byte escape sequences such as `E'\\303\\251'`, a format field wider than 8,192 characters and a value-changing cast such as `'01'::integer` likewise require a pin.
- The caller's argument types select a particular overload. For `missionary_directory(a,b,c)` the operator sees a possible retired caller even if the argument types would select a surviving three-argument overload. An incomplete `missionary_directory(a,` gives the same possible-caller result. A quoted SQL-shaped payload may also be reported when it is only data.
- A partial projection actually passes through the named outer column. For `SELECT profile_id FROM (SELECT 1 AS a, 2 AS profile_id) x(kept)` inside a donors query the operator sees a possible outer reader. Renaming a retired base table's columns may likewise report the relation even when its renamed fields go unused.
- a statement that holds a dollar-quoted literal with a `;` in it, other
  than an `EXECUTE` (whose expression is read whole), is read as two
  statements, so a qualified read on one side of that `;` whose alias is
  bound on the other, or a `SET` target after it, is not seen (piece 3,
  limit). A dollar-quoted literal is read as code because some run later,
  such as a scheduled job's command;
- nothing changes meaning silently: `to_jsonb(row) ->> 'profile_id'` returns
  NULL after the drop instead of failing;
- a read is seen through a subquery that opens a parenthesised join, through
  an alias given to a whole parenthesised join, or through an unresolved
  outer star carrying `tenant_id` (decisions 11 and 15);
- an `INSERT` or `UPDATE` trigger is safe beyond the scan and paths the rehearsal takes. A branch on a fixture value that never occurs produces no runtime result; only its static evidence is checked;
- application code is safe outside `apps/`, `packages/`, `scripts/` and
  `supabase/`, or where it assembles SQL from values. An external reporting script is absent from the repository findings.
- a Supabase chain is free of a retired column when the column arrives by
  another route: an imported constant, a function's result or parameter, a
  table name held in a variable, a builder continued in a later statement
  (`query = query.eq("tenant_id", t)`), `select("*")` or a hand-written REST
  address. Removing the four columns from `supabase.generated.ts` and running
  the type check catches only the cases the typed Supabase client rejects at
  compile time (such as `.eq("role", ...)` or inline `.update({ role })`, and
  `.select(...)` when the removed field is read from the result); calls the
  typed client does not reject — including an unread `.select("id, role")`,
  `.is`, `.not`, `.in`, `.order`, `.match`, `.or`, `onConflict`, or a cast
  write such as `.update(row as never)` — remain a limit of static checking
  even when the contract release regenerates `supabase.generated.ts`.

Where it does no flow analysis it errs toward a finding: a record variable
filled from a retired table and later from a table that keeps the column,
such as `r` from `donors` and then from `notification_queue`, still reports
`r.profile_id` as a `donors` read (review thread 4879256126); the way out is a
second record variable for the second table. A `MERGE` into a table that keeps
`profile_id`, with a retired table in its `USING`, reports its
`UPDATE SET profile_id` as a read of the retired table, since the write check
does not read `MERGE` (decision 2); so does a parenthesised
`SET (profile_id) = (…)` on a kept table beside a retired one, whose targets
are not blanked, and the same list on a retired table is reported as a read
beside its `sql-write`. A star over a retired table in a later branch of a
set operation is reported when the column read shares a retired column's
name, whatever position that column holds. A read through a CTE whose body
is a `MERGE`, a `DELETE … USING` or a body the scanner cannot classify
reports every retired table that carries the column, whichever table its
rows come from (decision 18).

## Frozen assertions kept and replaced (D-18)

| Before                                                                                                                                                                                                                                                                                                                                                   | After                                                                                                                                                                                                                                                                                                                                                                                                                                          | CI job                                           |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| Scanner unit, "finds an unqualified retired column in a statement that names only the retired tables, and leaves other tables' columns, parameters, aliases and strings alone": three multi-table statements (`missionaries` with `notification_queue`, `donors` with `eve_ai_settings_grants`, `profiles` with `donors`) were asserted to be no finding | The three are ambiguous between a retired column and a kept one, and are now reported (decision 1). The case keeps its single-table and negative lines and drops "other tables' columns" from its title. The describe block "resolves a bare retired column in a multi-table statement against the catalog's column sets" adds six cases: s10 and A4-P8 exactly, ambiguity, correlated subqueries, true negatives, row variables and `EXECUTE` | `ci.yml` `test-unit`                             |
| Realstack, "no live function or missionaries trigger outside the 16 retired for the contract drop names a dropped column": four schemas, `plpgsql` and `sql`, the retired set by name                                                                                                                                                                    | "… outside the 16 signatures retired for the contract drop names a dropped column, in any schema, and each retired signature exists exactly" (decisions 5 and 6), and "the scan sees a planted hidden reader in each form the drop would break silently" (s10 in `private`, `%ROWTYPE` in `platform`, `EXECUTE format()` in `document_cutover`)                                                                                                | `ci-integration.yml` `migrate-program-2675-2679` |
| Realstack, "in one rolled-back transaction: … the four columns drop without CASCADE, and a new login, … and private.accept_worker_invitation all still work"                                                                                                                                                                                             | "… the 16 retired signatures and then the four columns drop without CASCADE, every SQL routine but a planted hidden reader still compiles, and … a claim redemption all still work" (decision 9). Every earlier assertion in the case is kept                                                                                                                                                                                                  | `ci-integration.yml` `migrate-program-2675-2679` |
| None                                                                                                                                                                                                                                                                                                                                                     | Added: the column dependents (decision 7), PLAN:1013's foreign-key half (decision 8), the retired signatures' callers and dependents (decision 6) and the G7 guard (decision 10)                                                                                                                                                                                                                                                               | `ci-integration.yml` `migrate-program-2675-2679` |

Kept unchanged: the preflight's place in the migration's transaction and the
two review N2 refusal cases.

The review of T-A4 kept every earlier assertion and extended three cases: the
planted-reader case adds a quoted and a composite reader on a backfilled
account's branch; the trigger-function case (no trigger on `donors`,
`missionaries` or `profiles` reads a dropped column through `NEW` or
`OLD`) reads them quoted or in parentheses and adds two planted trigger
functions; and the rehearsal adds the three passes of decision 13. The
pinned list of decision 12 is a new case. Of the first row's three inputs,
the comma join of `donors` with `eve_ai_settings_grants` had no case of its
own once the three moved; the case "reports the frozen case's comma join"
gives it back and asserts the finding. It passed when added and fails
against the scanner before T-A4, which reported nothing.
