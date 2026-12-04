-- editor_name.sql — checks who may see an editor's name through editor_name().
--
-- Run it in the SQL editor (or via the Supabase MCP execute_sql) as postgres.
-- Everything happens inside one transaction that is rolled back, with made-up
-- @test.invalid editors, so it leaves the live data untouched. The last SELECT
-- lists every case; a passing run is all ok = true.

begin;

insert into public.allowed_emails (email, is_admin, display_name) values
    ('t-ann@test.invalid', false, 'Ann'),
    ('t-ben@test.invalid', false, '  ');

create temp table results (name text, ok boolean) on commit drop;
grant insert, select on results to authenticated, anon;

-- An editor sees the name, whatever the case of the email asked about.
select set_config('request.jwt.claims', '{"email":"t-ben@test.invalid","role":"authenticated"}', true);
set local role authenticated;
insert into results select 'editor sees the name', public.editor_name('T-Ann@test.invalid') = 'Ann';
insert into results select 'blank name falls back to the email', public.editor_name('t-ben@test.invalid') = 't-ben@test.invalid';
insert into results select 'someone off the list shows as their email', public.editor_name('t-gone@test.invalid') = 't-gone@test.invalid';
reset role;

-- Signed in but not an editor: nothing.
select set_config('request.jwt.claims', '{"email":"t-stranger@test.invalid","role":"authenticated"}', true);
set local role authenticated;
insert into results select 'non-editor gets nothing', public.editor_name('t-ann@test.invalid') is null;
reset role;

-- Signed out: not allowed to call it at all.
select set_config('request.jwt.claims', '{"role":"anon"}', true);
set local role anon;
do $$
begin
    perform public.editor_name('t-ann@test.invalid');
    insert into results values ('signed out cannot call it', false);
exception when insufficient_privilege then
    insert into results values ('signed out cannot call it', true);
end $$;
reset role;

select name, ok from results;

rollback;
