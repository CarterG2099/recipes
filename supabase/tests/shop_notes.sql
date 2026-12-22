-- shop_notes.sql — checks "How you shop": an editor saves their own book's
-- notes (trimmed, at most 1000 characters, empty clears them), sees them in
-- my_price_lookup(), and can't touch another book's.
--
-- Run it in the SQL editor (or via the Supabase MCP execute_sql) as postgres.
-- Everything happens inside one transaction that is rolled back, with made-up
-- @test.invalid people, so it leaves the live data untouched. A passing run is
-- all ok = true.

begin;

insert into public.allowed_emails (email, is_admin, household) values
    ('t-ann@test.invalid', false, 't-house'),
    ('t-cat@test.invalid', false, null);
insert into public.price_lookup_books (book, store_id, store_name, shop_notes) values
    ('household:t-house', '1', 't-store', null),
    ('t-cat@test.invalid', '1', 't-store', 'Cat''s own');

create temp table results (name text, ok boolean) on commit drop;
grant insert, select on results to authenticated, anon;

select set_config('request.jwt.claims', '{"email":"t-ann@test.invalid","role":"authenticated"}', true);
set local role authenticated;
select public.set_shop_notes('  Great Value when Walmart has it.  ');
insert into results select 'saved, trimmed, and shown back', public.my_price_lookup() ->> 'notes' = 'Great Value when Walmart has it.';
select public.set_shop_notes(repeat('x', 1200));
insert into results select 'kept to 1000 characters', length(public.my_price_lookup() ->> 'notes') = 1000;
select public.set_shop_notes('   ');
insert into results select 'blank clears them', public.my_price_lookup() ->> 'notes' is null;
insert into results select 'the books table stays hidden', (select count(*) from public.price_lookup_books) = 0;
reset role;
insert into results select 'another book''s notes are untouched',
    (select shop_notes from public.price_lookup_books where book = 't-cat@test.invalid') = 'Cat''s own';

select set_config('request.jwt.claims', '{"email":"t-nobody@test.invalid","role":"authenticated"}', true);
set local role authenticated;
select public.set_shop_notes('sneaky');
reset role;
insert into results select 'someone not on the list changes nothing',
    not exists (select 1 from public.price_lookup_books where shop_notes = 'sneaky');

set local role anon;
do $$
begin
    perform public.set_shop_notes('x');
    insert into results values ('signed out can''t call it', false);
exception when insufficient_privilege then
    insert into results values ('signed out can''t call it', true);
end $$;
reset role;

select name, ok from results;
rollback;
