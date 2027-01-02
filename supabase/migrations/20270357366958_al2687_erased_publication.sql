-- AL-2687 and AL-2683 (WP14, WP10, ADR-0239): an erased worker's names stay out of
-- what is published.
--
-- Publishing looks for the names of withheld workers in the records that hold them.
-- An erasure empties those records, so a draft, or an old release that no withdrawal
-- had recorded, could then be published with the name in its words.
--
-- 1. Marks, not names. Before an erasure empties anything, private.mark_erased_names
--    writes a mark for each name that the publish check withholds for that worker: the
--    SHA-256 of a random key of the organization, followed by the folded name. The names
--    are those of private.withheld_folded_names_for_parties, so a name of one word is
--    still not looked for. A mark can be compared with the words of a page. It cannot be
--    read back, and the same name has another mark in another organization. Whoever can
--    read both tables can still test a guess: marks are pseudonymous, not anonymous. No
--    role can read them or ask about a name.
-- 2. The same comparison. A joining character (U+200C) is read as nothing or as the end
--    of a word, on either side, as in private.screened_line_names. Each such spelling
--    has a mark. Beyond six joining characters in one name, only its letters are
--    compared, which can refuse more and never less.
-- 3. Who asks: private.screen_publish_withheld_names (publishing, and old web addresses),
--    private.site_page_branch (the new addresses of the pages below a page that moves),
--    private.refuse_worker_name_in_fund and private.texts_naming_withheld_worker. They
--    answer as they did while the person was a withheld worker. Words outside a page are
--    not compared with the name of the worker's own fund, as before.
-- 4. The last guard. A trigger refuses a release, or a page or menu going live, whose
--    words or address hold a mark, with the message of the other guards of an erasure
--    ('erased_person_is_final'). It also covers a live page whose address changes.
--
-- Unchanged: releases, withdrawals and drafts, other organizations, who may erase, and
-- every grant of a command. This file opens neither door of erase_person. Nothing is
-- written until an erasure runs. No command removes a mark.
--
-- It stops if a worker was erased before it: those names are gone and have no mark.
--
-- Running release: it calls none of the new objects, and the changed functions keep their
-- signatures, answers and errors.
--
-- Locks, until COMMIT: SHARE ROW EXCLUSIVE on site_releases and site_release_heads for the
-- triggers, and on tenants and parties for the foreign keys. Writes to them wait.
-- Nothing is scanned. Each wait is at most five seconds.
--
-- Recovery. This file runs in one transaction. A second run stops at the first
-- CREATE TABLE and changes nothing. The check is true only once this file has
-- committed. Then follow docs/ops/release-job.md, "If the migration committed but
-- its ledger row is missing".
-- Check begins
-- SELECT pg_catalog.to_regclass('private.erased_name_marks') IS NOT NULL AS committed;
-- Check ends
--
-- Grants: docs/security/function-execute-grants/al-2687-erased-publication.md.
-- Operation: docs/ops/erased-publication.md.
-- Down: rollback_20270357366958_al2687_erased_publication.sql.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

CREATE TABLE private.erased_name_keys (
  tenant_id uuid PRIMARY KEY REFERENCES public.tenants (id) ON DELETE RESTRICT,
  key bytea NOT NULL CHECK (pg_catalog.octet_length(key) = 32)
);
COMMENT ON TABLE private.erased_name_keys IS
  'One random key for each organization that erased a worker. It goes into every mark of private.erased_name_marks (ADR-0239).';

CREATE TABLE private.erased_name_marks (
  tenant_id uuid NOT NULL REFERENCES private.erased_name_keys (tenant_id) ON DELETE RESTRICT,
  party_id uuid NOT NULL,
  letters integer NOT NULL CHECK (letters > 0),
  mark bytea NOT NULL CHECK (pg_catalog.octet_length(mark) = 32),
  own_name boolean NOT NULL,
  PRIMARY KEY (tenant_id, mark, party_id),
  FOREIGN KEY (tenant_id) REFERENCES public.tenants (id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, party_id) REFERENCES public.parties (tenant_id, id) ON DELETE RESTRICT
);
CREATE INDEX erased_name_marks_party_idx ON private.erased_name_marks (tenant_id, party_id);
COMMENT ON TABLE private.erased_name_marks IS
  'Keyed hashes of the names an erasure removed, so that publishing can still refuse them. letters is the number of letters in the name; own_name is false for the name of the worker''s fund and for a web address (ADR-0239).';

DO $$
DECLARE
  v_table text;
BEGIN
  IF EXISTS (SELECT 1 FROM private.erased_parties AS e
               JOIN public.missionaries AS m ON m.tenant_id = e.tenant_id AND m.party_id = e.party_id) THEN
    RAISE EXCEPTION 'A worker was erased before names were marked. Check that organization''s drafts and releases by hand first.'
      USING ERRCODE = '55000';
  END IF;
  FOREACH v_table IN ARRAY ARRAY['erased_name_keys', 'erased_name_marks'] LOOP
    EXECUTE pg_catalog.format('ALTER TABLE private.%I OWNER TO postgres', v_table);
    EXECUTE pg_catalog.format('ALTER TABLE private.%I ENABLE ROW LEVEL SECURITY', v_table);
    EXECUTE pg_catalog.format('ALTER TABLE private.%I FORCE ROW LEVEL SECURITY', v_table);
    EXECUTE pg_catalog.format(
      'REVOKE ALL ON TABLE private.%I FROM PUBLIC, anon, authenticated, service_role, tenant_guard', v_table);
  END LOOP;
END $$;

-- What is hashed for a name, or for words of a page that could be one. Both begin and end
-- with the sign between words: a space, or a hyphen in an address. A name is found when
-- the two lists share an entry. '*' and '!' come before the letters alone, for a page or
-- a name with too many joining characters to spell out.
CREATE FUNCTION private.name_spellings(p_name text, p_is_name boolean)
RETURNS text[]
LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE SET search_path = ''
AS $$
DECLARE
  v_break text := pg_catalog.left(p_name, 1);
  v_letters text := v_break || pg_catalog.translate(p_name, E' -\u200C', '');
  v_parts text[] := pg_catalog.string_to_array(pg_catalog.btrim(p_name, E' -\u200C'), E'\u200C');
  v_all text[] := ARRAY[v_break || v_parts[1]];
  v_many boolean := pg_catalog.cardinality(v_parts) > 7;
BEGIN
  IF v_many THEN
    RETURN CASE WHEN p_is_name THEN ARRAY['!' || v_letters, '*' || v_letters] ELSE ARRAY['*' || v_letters] END;
  END IF;
  FOR i IN 2..pg_catalog.cardinality(v_parts) LOOP
    SELECT pg_catalog.array_agg(s.spelling || b.sign || v_parts[i]) INTO v_all
      FROM pg_catalog.unnest(v_all) AS s (spelling)
     CROSS JOIN (VALUES (''), (v_break)) AS b (sign);
  END LOOP;
  RETURN v_all || (CASE WHEN p_is_name THEN '*' ELSE '!' END || v_letters);
END $$;

-- The caller has set do_not_publish, so the alias counts as a name, and has emptied nothing.
CREATE FUNCTION private.mark_erased_names(p_tenant_id uuid, p_party_ids uuid[])
RETURNS void
LANGUAGE plpgsql SET search_path = ''
AS $$
DECLARE
  v_key bytea;
BEGIN
  INSERT INTO private.erased_name_keys (tenant_id, key)
  VALUES (p_tenant_id, pg_catalog.sha256(
    pg_catalog.uuid_send(pg_catalog.gen_random_uuid()) || pg_catalog.uuid_send(pg_catalog.gen_random_uuid())))
  ON CONFLICT (tenant_id) DO NOTHING;
  SELECT k.key INTO STRICT v_key FROM private.erased_name_keys AS k WHERE k.tenant_id = p_tenant_id;

  INSERT INTO private.erased_name_marks (tenant_id, party_id, letters, mark, own_name)
  SELECT p_tenant_id, n.party_id,
         pg_catalog.char_length(pg_catalog.translate(n.name, E' -\u200C', '')),
         pg_catalog.sha256(v_key || pg_catalog.convert_to(s.spelling, 'UTF8')),
         pg_catalog.bool_or(EXISTS (
           SELECT 1 FROM private.withheld_worker_names(p_tenant_id) AS w
            WHERE w.party_id = n.party_id AND ' ' || w.folded_name || ' ' = n.name))
    FROM (SELECT party.id AS party_id, pat.name
            FROM pg_catalog.unnest(p_party_ids) AS party (id)
           CROSS JOIN LATERAL pg_catalog.unnest(
             private.withheld_folded_names_for_parties(p_tenant_id, ARRAY[party.id])) AS pat (name)) AS n
   CROSS JOIN LATERAL pg_catalog.unnest(private.name_spellings(n.name, true)) AS s (spelling)
   GROUP BY 1, 2, 3, 4
  ON CONFLICT (tenant_id, mark, party_id) DO NOTHING;
END $$;

-- The screened lines that hold an erased name. Each run of whole words that has as many
-- letters as some erased name is hashed, and one query compares the runs of a line.
CREATE FUNCTION private.lines_naming_erased(p_tenant_id uuid, p_lines text[], p_own_names_only boolean)
RETURNS SETOF text
LANGUAGE plpgsql STABLE SET search_path = ''
AS $$
DECLARE
  v_key bytea;
  v_lengths integer[];
  v_longest integer;
  v_line text;
  v_break text;
  v_words text[];
  v_sizes integer[];
  v_runs text[];
  v_run_letters integer[];
  v_run text;
  v_letters integer;
BEGIN
  SELECT k.key INTO v_key FROM private.erased_name_keys AS k WHERE k.tenant_id = p_tenant_id;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  SELECT pg_catalog.array_agg(DISTINCT m.letters), pg_catalog.max(m.letters) INTO v_lengths, v_longest
    FROM private.erased_name_marks AS m
   WHERE m.tenant_id = p_tenant_id AND (m.own_name OR NOT p_own_names_only);
  IF v_longest IS NULL THEN
    RETURN;
  END IF;

  FOR v_line IN SELECT DISTINCT l.line FROM pg_catalog.unnest(p_lines) AS l (line)
                 WHERE pg_catalog.translate(l.line, E' -\u200C', '') <> '' LOOP
    v_break := pg_catalog.left(v_line, 1);
    -- Each word keeps the sign before it: a break, or the joining character that ties it
    -- to the word before.
    SELECT pg_catalog.array_agg(
             CASE WHEN pg_catalog.left(w.word, 1) = E'\u200C' THEN w.word ELSE v_break || w.word END ORDER BY w.ord),
           pg_catalog.array_agg(
             pg_catalog.char_length(pg_catalog.ltrim(w.word, E'\u200C')) ORDER BY w.ord)
      INTO v_words, v_sizes
      FROM pg_catalog.string_to_table(
             pg_catalog.replace(pg_catalog.btrim(v_line, E' -\u200C'), E'\u200C', v_break || E'\u200C'), v_break)
           WITH ORDINALITY AS w (word, ord);
    v_runs := '{}';
    v_run_letters := '{}';
    FOR i IN 1..pg_catalog.cardinality(v_words) LOOP
      v_run := v_break || pg_catalog.substr(v_words[i], 2);
      v_letters := v_sizes[i];
      FOR j IN i + 1..pg_catalog.cardinality(v_words) + 1 LOOP
        EXIT WHEN v_letters > v_longest;
        IF v_letters = ANY (v_lengths) THEN
          v_runs := pg_catalog.array_append(v_runs, v_run);
          v_run_letters := pg_catalog.array_append(v_run_letters, v_letters);
        END IF;
        EXIT WHEN j > pg_catalog.cardinality(v_words);
        v_run := v_run || v_words[j];
        v_letters := v_letters + v_sizes[j];
      END LOOP;
    END LOOP;
    IF EXISTS (
      SELECT 1
        FROM (SELECT DISTINCT r.run, r.letters FROM ROWS FROM (
                pg_catalog.unnest(v_runs), pg_catalog.unnest(v_run_letters)) AS r (run, letters)) AS r
       CROSS JOIN LATERAL pg_catalog.unnest(
         CASE WHEN pg_catalog.strpos(r.run, E'\u200C') > 0 THEN private.name_spellings(r.run, false)
              ELSE ARRAY[r.run, '!' || v_break || pg_catalog.translate(r.run, ' -', '')] END) AS s (spelling)
        JOIN private.erased_name_marks AS m
          ON m.letters = r.letters
         AND m.mark = pg_catalog.sha256(v_key || pg_catalog.convert_to(s.spelling, 'UTF8'))
       WHERE m.tenant_id = p_tenant_id AND (m.own_name OR NOT p_own_names_only)
    ) THEN
      RETURN NEXT v_line;
    END IF;
  END LOOP;
END $$;

CREATE FUNCTION private.refuse_erased_names()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_path text := NEW.path;
  v_body jsonb;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM private.erased_name_keys AS k WHERE k.tenant_id = NEW.tenant_id) THEN
    RETURN NEW;
  END IF;
  IF TG_TABLE_NAME = 'site_releases' THEN
    v_body := NEW.body;
  ELSE
    SELECT r.body, r.path INTO v_body, v_path
      FROM public.site_releases AS r WHERE r.tenant_id = NEW.tenant_id AND r.id = NEW.release_id;
  END IF;
  -- Nothing makes the address of a live page equal the one in its release: read both.
  IF EXISTS (SELECT 1 FROM private.lines_naming_erased(NEW.tenant_id, ARRAY(
       SELECT e.line FROM private.extract_screened_entries(NEW.doc_kind, v_path, v_body) AS e
       UNION ALL
       SELECT private.screened_address_lines(NEW.path)
     ), false)) THEN
    RAISE EXCEPTION 'erased_person_is_final' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER refuse_erased_names BEFORE INSERT ON public.site_releases
  FOR EACH ROW EXECUTE FUNCTION private.refuse_erased_names();
CREATE TRIGGER refuse_erased_names BEFORE INSERT OR UPDATE OF status, release_id, path ON public.site_release_heads
  FOR EACH ROW WHEN (NEW.status = 'live') EXECUTE FUNCTION private.refuse_erased_names();

DO $$
DECLARE
  v_signature text;
BEGIN
  FOREACH v_signature IN ARRAY ARRAY[
    'private.name_spellings(text,boolean)', 'private.mark_erased_names(uuid,uuid[])',
    'private.lines_naming_erased(uuid,text[],boolean)', 'private.refuse_erased_names()'] LOOP
    EXECUTE pg_catalog.format('ALTER FUNCTION %s OWNER TO postgres', v_signature);
    EXECUTE pg_catalog.format(
      'REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated, service_role, tenant_guard', v_signature);
  END LOOP;
END $$;

-- Each piece must be in the function in force exactly once, or nothing changes. Owners,
-- grants, settings and comments stay as they are.
DO $patch$
DECLARE
  p record;
  v_def text;
BEGIN
  FOR p IN SELECT * FROM (VALUES
    ('private.withdraw_erased_workers(uuid,uuid[],uuid[])',
     $b$  PERFORM private.withdraw_site_releases_for_parties($b$,
     $a$  PERFORM private.mark_erased_names(p_tenant_id, p_party_ids);
  PERFORM private.withdraw_site_releases_for_parties($a$),
    ('private.screen_publish_withheld_names(uuid,text,jsonb,jsonb)',
     $b$  IF pg_catalog.cardinality(v_names) = 0 THEN$b$,
     $a$  IF pg_catalog.cardinality(v_names) = 0
     AND NOT EXISTS (SELECT 1 FROM private.erased_name_keys AS k WHERE k.tenant_id = p_tenant_id) THEN$a$),
    ('private.screen_publish_withheld_names(uuid,text,jsonb,jsonb)',
     $b$     WHERE private.screened_line_names_any(e.line, v_names)
$b$,
     $a$     WHERE private.screened_line_names_any(e.line, v_names)
        OR e.line IN (SELECT private.lines_naming_erased(p_tenant_id, ARRAY(SELECT l.line FROM entries AS l), false))
$a$),
    ('private.site_page_branch(uuid,uuid,uuid,text)',
     $b$        ) THEN 'Choose another address to protect a worker.'$b$,
     $a$        ) OR EXISTS (SELECT 1 FROM private.lines_naming_erased(p_tenant_id, c.lines, false))
          THEN 'Choose another address to protect a worker.'$a$),
    ('private.site_page_branch(uuid,uuid,uuid,text)',
     $b$      WHEN pg_catalog.cardinality(v_names)>0 AND EXISTS (
        SELECT FROM private.screened_address_lines(p_path) AS l(line)
        CROSS JOIN pg_catalog.unnest(v_names) AS n(pattern)
        WHERE private.screened_line_names(l.line, n.pattern)
      ) THEN 'Choose another address to protect a worker.'$b$,
     $a$      WHEN pg_catalog.cardinality(v_names)>0 AND EXISTS (
        SELECT FROM private.screened_address_lines(p_path) AS l(line)
        CROSS JOIN pg_catalog.unnest(v_names) AS n(pattern)
        WHERE private.screened_line_names(l.line, n.pattern)
      ) OR EXISTS (SELECT 1 FROM private.lines_naming_erased(p_tenant_id, ARRAY(SELECT l.line FROM private.screened_address_lines(p_path) AS l(line)), false))
        THEN 'Choose another address to protect a worker.'$a$),
    ('private.refuse_worker_name_in_fund(uuid,text,text)',
     $b$  IF v_in_name THEN$b$,
     $a$  IF v_in_name OR EXISTS (SELECT 1 FROM private.lines_naming_erased(p_tenant_id, ARRAY[v_name], true)) THEN$a$),
    ('private.refuse_worker_name_in_fund(uuid,text,text)',
     $b$  IF v_in_note THEN$b$,
     $a$  IF v_in_note OR EXISTS (SELECT 1 FROM private.lines_naming_erased(p_tenant_id, ARRAY[v_note], true)) THEN$a$),
    ('private.texts_naming_withheld_worker(uuid,text[])',
     $b$      WHERE private.screened_line_names(f.plain, ' ' || w.folded_name || ' ')
   );$b$,
     $a$      WHERE private.screened_line_names(f.plain, ' ' || w.folded_name || ' ')
   )
      OR f.plain IN (SELECT private.lines_naming_erased(p_tenant_id, ARRAY(SELECT l.plain FROM folded AS l), true));$a$)
  ) AS v (target, old_text, new_text) LOOP
    v_def := pg_catalog.pg_get_functiondef(pg_catalog.to_regprocedure(p.target));
    IF v_def IS NULL
       OR pg_catalog.cardinality(pg_catalog.string_to_array(v_def, p.old_text)) <> 2
       OR pg_catalog.strpos(v_def, p.new_text) > 0 THEN
      RAISE EXCEPTION 'Unexpected definition of %', p.target;
    END IF;
    EXECUTE pg_catalog.replace(v_def, p.old_text, p.new_text);
  END LOOP;
END $patch$;

COMMIT;
