-- Rollback of 20270357480200_al1359_card_link_screening.sql (AL-1359).
-- Restores the body from 20261202011100_wp7_3_publish_commands.sql, which reads
-- an address in a section's list as plain words. Take back the release that
-- publishes Cards sections first. It can run more than once.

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
