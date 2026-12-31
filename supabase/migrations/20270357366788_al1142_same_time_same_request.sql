-- AL-1142: a change to who takes part, sent again with the same time in another spelling.
--
-- A receipt keeps a hash of the request, and save_field_support_person took it from the text as
-- it was sent. So 12:00:00Z and 12:00:00.000Z, or 14:00:00+02:00, which are one time, were two
-- requests: a person who repeated a command after a lost answer read that its ID was used for
-- something else.
--
-- 1. private.field_person_request_digests(request): the hashes of one request. The first is the
--    one a receipt keeps. The time stands in it in UTC, to the millisecond as the page sends it,
--    or to the microsecond when it is that exact. No time and a time that is null are the same.
--    The others are what an older receipt of the same request can hold: the text as it was sent,
--    and the same time in UTC with fewer or more digits, or with +00:00.
-- 2. save_field_support_person keeps the first, and knows a request again by any of them.
--
-- A time that differs by one microsecond stays another request. The record keeps a time to the
-- microsecond, so what a caller writes beyond that doesn't make a request another one.
--
-- The page always sent the form that is kept, so its receipts have the hash they had, before
-- this file and after its rollback. An older receipt whose time was written in another zone is
-- known again only by that same text. Any other spelling still answers that the ID was used, and
-- nothing is saved twice.
--
-- Locks. None but those of the functions' own rows in the catalogue.
--
-- Recovery. The whole file is one transaction, so a run that fails leaves nothing behind and
-- can run again as it is. After a run that committed, a second run stops at the new function
-- with 42723 and changes nothing. Whether the file has committed:
-- SELECT to_regprocedure('private.field_person_request_digests(jsonb)') IS NOT NULL;
-- Grants: docs/security/function-execute-grants/al-1141-command-id-scope.md.
-- Down: rollback_20270357366788_al1142_same_time_same_request.sql.

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE FUNCTION private.field_person_request_digests(p_request JSONB)
RETURNS JSONB[]
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  WITH asked AS (
    SELECT k.key, (p_request ->> k.key)::TIMESTAMPTZ AT TIME ZONE 'UTC' AS at
      FROM (VALUES (CASE p_request ->> 'action'
                      WHEN 'add' THEN 'starts_at'
                      WHEN 'end_association' THEN 'ends_at'
                    END)) AS k(key)
  ), form AS (
    SELECT p_request || pg_catalog.jsonb_build_object(a.key, NULL) AS request, 1 AS place
      FROM asked AS a
     WHERE a.key IS NOT NULL
       AND a.at IS NULL
    UNION ALL
    SELECT p_request || pg_catalog.jsonb_build_object(
             a.key,
             pg_catalog.to_char(a.at, 'YYYY-MM-DD"T"HH24:MI:SS')
               || CASE WHEN d.digits > 0 THEN '.' ELSE '' END
               || pg_catalog.left(u.micros, d.digits)
               || z.zone),
           CASE WHEN z.zone = 'Z' AND d.digits = (CASE WHEN u.exact <= 3 THEN 3 ELSE 6 END)
             THEN 1 ELSE 2 END
      FROM asked AS a
     CROSS JOIN LATERAL (
       SELECT pg_catalog.to_char(a.at, 'US') AS micros,
              pg_catalog.length(pg_catalog.rtrim(pg_catalog.to_char(a.at, 'US'), '0')) AS exact
     ) AS u
     CROSS JOIN LATERAL pg_catalog.generate_series(u.exact, 6) AS d(digits)
     CROSS JOIN (VALUES ('Z'), ('+00:00')) AS z(zone)
     -- These are the years that four digits can write.
     WHERE a.at >= '0001-01-01'
       AND a.at < '10000-01-01'
    UNION ALL
    SELECT p_request, 3
  )
  SELECT pg_catalog.array_agg(
           pg_catalog.jsonb_build_object(
             'sha256',
             pg_catalog.encode(
               pg_catalog.sha256(pg_catalog.convert_to(f.request::TEXT, 'UTF8')), 'hex'))
           ORDER BY f.place)
    FROM form AS f;
$$;
ALTER FUNCTION private.field_person_request_digests(JSONB) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.field_person_request_digests(JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.field_person_request_digests(JSONB) TO tenant_guard;

COMMENT ON FUNCTION private.field_person_request_digests(JSONB) IS
  'The hashes that a receipt of this request can hold: first the one that is kept now, then those of older receipts of the same request (AL-1142).';

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;

-- The function below changes in the named places only, so whatever else its text says stays.
DO $patch$
DECLARE
  change RECORD;
  v_definition TEXT;
  v_place INTEGER;
BEGIN
  FOR change IN
    SELECT v.target,
           pg_catalog.array_agg(v.old_text ORDER BY v.place) AS old_texts,
           pg_catalog.array_agg(v.new_text ORDER BY v.place) AS new_texts
      FROM (VALUES
      ('tenant_guard.save_field_support_person(uuid,jsonb,uuid,uuid)', 1,
       $old$  v_digest := pg_catalog.jsonb_build_object(
    'sha256',
    pg_catalog.encode(
      pg_catalog.sha256(pg_catalog.convert_to(p_request::TEXT, 'UTF8')), 'hex')
  );
$old$,
       $new$  v_digest := (private.field_person_request_digests(p_request))[1];
$new$),
      ('tenant_guard.save_field_support_person(uuid,jsonb,uuid,uuid)', 2,
       $old$       OR v_receipt.command_payload IS DISTINCT FROM v_digest THEN
$old$,
       $new$       OR (v_receipt.command_payload = ANY (private.field_person_request_digests(p_request))) IS NOT TRUE THEN
$new$)
      ) AS v(target, place, old_text, new_text)
     GROUP BY v.target
     ORDER BY v.target
  LOOP
    v_definition := pg_catalog.pg_get_functiondef(change.target::REGPROCEDURE);

    FOR v_place IN 1 .. pg_catalog.cardinality(change.old_texts) LOOP
      IF pg_catalog.length(v_definition)
           - pg_catalog.length(pg_catalog.replace(v_definition, change.old_texts[v_place], ''))
         <> pg_catalog.length(change.old_texts[v_place]) THEN
        RAISE EXCEPTION 'Unexpected text of %, change %', change.target, v_place;
      END IF;

      v_definition := pg_catalog.replace(
        v_definition, change.old_texts[v_place], change.new_texts[v_place]);
    END LOOP;

    SET LOCAL ROLE tenant_guard;
    EXECUTE v_definition;
    RESET ROLE;
  END LOOP;
END;
$patch$;

REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

COMMIT;
