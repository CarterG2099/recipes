-- kitchen_notes.sql — checks the kitchen notes page's table: anyone can read
-- the notes, only an allowlisted editor can add, change or remove them, and a
-- section always has a title.
--
-- Run it in the SQL editor (or via the Supabase MCP execute_sql) as postgres.
-- Everything happens inside one transaction that is rolled back, with made-up
-- @test.invalid people, so it leaves the live data untouched. A passing run is
-- all ok = true.

begin;

insert into public.allowed_emails (email, is_admin) values ('t-ann@test.invalid', false);
insert into public.kitchen_notes (title, tips, position) values ('t-note', array['Whey: dries'], 900);

create temp table results (name text, ok boolean) on commit drop;
grant insert, select on results to authenticated, anon;

set local role anon;
insert into results select 'signed out can read', exists (select 1 from public.kitchen_notes where title = 't-note');
do $$
begin
    insert into public.kitchen_notes (title) values ('t-anon');
    insert into results values ('signed out can''t add', false);
exception when insufficient_privilege then
    insert into results values ('signed out can''t add', true);
end $$;
update public.kitchen_notes set title = 't-anon' where title = 't-note';
delete from public.kitchen_notes where title = 't-note';
reset role;
insert into results select 'signed out can''t change or remove', exists (select 1 from public.kitchen_notes where title = 't-note');

select set_config('request.jwt.claims', '{"email":"t-nobody@test.invalid","role":"authenticated"}', true);
set local role authenticated;
do $$
begin
    insert into public.kitchen_notes (title) values ('t-nobody');
    insert into results values ('someone not on the list can''t add', false);
exception when insufficient_privilege then
    insert into results values ('someone not on the list can''t add', true);
end $$;
update public.kitchen_notes set title = 't-nobody' where title = 't-note';
delete from public.kitchen_notes where title = 't-note';
reset role;
insert into results select 'someone not on the list can''t change or remove', exists (select 1 from public.kitchen_notes where title = 't-note');

select set_config('request.jwt.claims', '{"email":"t-ann@test.invalid","role":"authenticated"}', true);
set local role authenticated;
insert into public.kitchen_notes (title, tips, position, created_by) values ('t-ann', array['a', 'b'], 901, 't-ann@test.invalid');
update public.kitchen_notes set tips = array['Casein: moist'], position = 902 where title = 't-note';
insert into results select 'an editor adds and changes',
    exists (select 1 from public.kitchen_notes where title = 't-ann')
    and (select tips from public.kitchen_notes where title = 't-note') = array['Casein: moist'];
delete from public.kitchen_notes where title = 't-ann';
insert into results select 'an editor removes', not exists (select 1 from public.kitchen_notes where title = 't-ann');
do $$
begin
    insert into public.kitchen_notes (title) values ('   ');
    insert into results values ('a blank title is refused', false);
exception when check_violation then
    insert into results values ('a blank title is refused', true);
end $$;
reset role;

select name, ok from results;
rollback;
