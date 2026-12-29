-- AL-1359: an address inside a section's list is read as an address.
--
-- A Cards section keeps its links one level deeper than the other sections, in
-- its items. private.walk_screened_json chose how to read a text by the label
-- of the section's own field, so an address in a list was read as plain words.
-- A text under one of the four address keys now goes through
-- private.screened_address_lines, as every other link does, and is reported as
-- the link address.
--
-- Only the body changes. The signature, owner, volatility, search path and
-- grants stay the same, and no table, row, index or policy changes. No released
-- page holds a Cards section yet, so nothing is read again.
-- Grants: docs/security/function-execute-grants/al-1359-card-addresses.md.
--
-- Recovery. This transaction replaces one function body. A second run has the
-- same effect. This read-only check returns true after commit:
-- Check begins
-- SELECT EXISTS (SELECT 1 FROM pg_catalog.pg_proc
--                 WHERE oid = pg_catalog.to_regprocedure('private.walk_screened_json(text,integer,text,jsonb)')
--                   AND pg_catalog.strpos(prosrc, 'ELSIF p_key IN (''primaryCtaHref'', ''buttonHref'', ''href'', ''url'')') > 0)
--     AS committed;
-- Check ends
--
-- Down: rollback_20270357366620_al1359_card_link_screening.sql.

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION private.walk_screened_json(p_label TEXT, p_ord INTEGER, p_key TEXT, p_val JSONB)
RETURNS TABLE (label_name TEXT, ord INTEGER, line TEXT)
LANGUAGE plpgsql
IMMUTABLE
PARALLEL SAFE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_type TEXT;
  v_folded TEXT;
  v_k TEXT;
  v_v JSONB;
  v_elem JSONB;
BEGIN
  IF p_val IS NULL THEN
    RETURN;
  END IF;
  v_type := pg_catalog.jsonb_typeof(p_val);
  IF v_type = 'string' THEN
    IF COALESCE(p_key, '') NOT IN (
      'schemaVersion', 'family', 'blockType', 'type', 'format',
      'linkType', 'relationTo', 'missionaryId', 'fundId',
      'mediaId', 'backgroundImageId', 'version',
      'openInNewTab', 'newTab', 'tag', 'listType', 'direction'
    ) THEN
      IF p_label IN ('page address', 'link address', 'navigation links') THEN
        RETURN QUERY
          SELECT p_label, p_ord, al.line
            FROM private.screened_address_lines(p_val #>> '{}') AS al(line);
      ELSIF p_key IN ('primaryCtaHref', 'buttonHref', 'href', 'url') THEN
        RETURN QUERY
          SELECT 'link address'::TEXT, 9::INTEGER, al.line
            FROM private.screened_address_lines(p_val #>> '{}') AS al(line);
      ELSE
        v_folded := private.fold_name_for_screening(p_val #>> '{}');
        IF v_folded <> '' THEN
          label_name := p_label;
          ord := p_ord;
          line := ' ' || v_folded || ' ';
          RETURN NEXT;
        END IF;
      END IF;
    END IF;
    RETURN;
  END IF;
  IF v_type = 'object' THEN
    FOR v_k, v_v IN SELECT e.key, e.value FROM pg_catalog.jsonb_each(p_val) AS e(key, value) LOOP
      RETURN QUERY
        SELECT w.label_name, w.ord, w.line
          FROM private.walk_screened_json(p_label, p_ord, v_k, v_v) AS w;
    END LOOP;
  ELSIF v_type = 'array' THEN
    FOR v_elem IN SELECT a.elem FROM pg_catalog.jsonb_array_elements(p_val) AS a(elem) LOOP
      RETURN QUERY
        SELECT w.label_name, w.ord, w.line
          FROM private.walk_screened_json(p_label, p_ord, p_key, v_elem) AS w;
    END LOOP;
  END IF;
END;
$$;

COMMIT;
