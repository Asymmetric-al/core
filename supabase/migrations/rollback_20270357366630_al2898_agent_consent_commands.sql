-- Rollback of 20270357366630 (AL-2898). It takes away the commands and the triggers and keeps every
-- row: requests, connections, tokens and audit rows are evidence. Afterwards nobody can end a
-- connection by hand; stop_agent and the program's own revoke still do. Turn the setting for
-- agents' connections off first. A lost web address no longer ends its connections either: every
-- use still compares the address, but a connection made for an address that is lost while the
-- triggers are away stays open in the table, and applying the migration again doesn't end it.

BEGIN;
SET LOCAL lock_timeout = '5s';

DROP TRIGGER site_domains_end_agent_connections ON public.site_domains;
DROP TRIGGER site_domains_removed_end_agent_connections ON public.site_domains;
DROP TRIGGER sites_end_agent_connections ON public.sites;
DROP FUNCTION private.end_connections_of_lost_address();
DROP FUNCTION public.start_agent_connection(UUID, UUID, TEXT, TEXT, TEXT, TEXT, TEXT[], TEXT);
DROP FUNCTION public.check_agent_client(UUID, UUID, TEXT);
DROP FUNCTION public.allow_agent_connection(UUID, UUID, UUID, UUID, TEXT[], BYTEA);
DROP FUNCTION public.refuse_agent_connection(UUID, UUID);
DROP FUNCTION public.end_agent_connection(UUID, UUID);
DROP FUNCTION public.end_program_connections(UUID, TEXT);
DROP FUNCTION public.stop_all_agents(UUID, TEXT);
DROP FUNCTION public.list_agent_connections(UUID, UUID);
SET LOCAL ROLE tenant_guard;
DROP FUNCTION tenant_guard.start_agent_connection(UUID, UUID, TEXT, TEXT, TEXT, TEXT, TEXT[], TEXT);
DROP FUNCTION tenant_guard.check_agent_client(UUID, UUID, TEXT);
DROP FUNCTION tenant_guard.allow_agent_connection(UUID, UUID, UUID, UUID, TEXT[], BYTEA);
DROP FUNCTION tenant_guard.refuse_agent_connection(UUID, UUID);
DROP FUNCTION tenant_guard.end_agent_connection(UUID, UUID);
DROP FUNCTION tenant_guard.end_program_connections(UUID, TEXT);
DROP FUNCTION tenant_guard.stop_all_agents(UUID, TEXT);
DROP FUNCTION tenant_guard.list_agent_connections(UUID, UUID);
RESET ROLE;
DROP FUNCTION private.lock_own_agent_request(tenant_guard.command_context, UUID);
DROP FUNCTION private.agent_request_is_open(authz.agent_authorization_requests);
DROP FUNCTION private.agent_code_is_open(authz.agent_authorization_requests);
DROP FUNCTION private.usable_agent_rights(UUID, UUID, UUID, TEXT[]);
DROP FUNCTION private.first_agent_connection_end(authz.agent_connections);

SELECT pg_notify('pgrst', 'reload schema');

COMMIT;
