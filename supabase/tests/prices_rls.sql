-- prices_rls.sql — checks the prices and receipts policies against real RLS.
--
-- Run it in the SQL editor (or via the Supabase MCP execute_sql) as postgres.
-- Everything happens inside one transaction that is rolled back, with made-up
-- @test.invalid editors, so it leaves the live data untouched. The last SELECT
-- lists every case; a passing run is all ok = true.

begin;

insert into public.allowed_emails (email, is_admin, household) values
    ('t-ann@test.invalid', false, 't-house'),
    ('t-ben@test.invalid', false, 't-house'),
    ('t-cat@test.invalid', false, null);

create temp table results (name text, ok boolean) on commit drop;
grant insert, select on results to authenticated, anon;

-- Ann adds a price and a receipt; both land in the household's book.
select set_config('request.jwt.claims', '{"email":"t-ann@test.invalid","role":"authenticated"}', true);
set local role authenticated;
insert into public.prices (name, size, price) values ('t-black beans', '15 oz can', 0.78);
insert into public.receipts (items) values ('[{"name":"t-black beans","price":0.78}]');
insert into results select 'my_price_book is the household', public.my_price_book() = 'household:t-house';
insert into results select 'price saved in the household book',
    (select book from public.prices where name = 't-black beans') = 'household:t-house';
-- Ann cannot write into someone else's book.
do $$
begin
    insert into public.prices (book, name, price) values ('t-cat@test.invalid', 't-sneaky', 1);
    insert into results values ('cannot add to another book', false);
exception when insufficient_privilege then
    insert into results values ('cannot add to another book', true);
end $$;
reset role;

-- Ben, same household, sees and changes it.
select set_config('request.jwt.claims', '{"email":"t-ben@test.invalid","role":"authenticated"}', true);
set local role authenticated;
insert into results select 'household member sees the price', count(*) = 1 from public.prices where name = 't-black beans';
insert into results select 'household member sees the receipt', count(*) = 1 from public.receipts where book = 'household:t-house';
with u as (update public.prices set price = 0.82 where name = 't-black beans' returning 1)
insert into results select 'household member can update the price', count(*) = 1 from u;
reset role;

-- Cat, no household, has her own book and cannot see or touch theirs.
select set_config('request.jwt.claims', '{"email":"t-cat@test.invalid","role":"authenticated"}', true);
set local role authenticated;
insert into results select 'no household: own book is the email', public.my_price_book() = 't-cat@test.invalid';
insert into results select 'outsider sees no prices of theirs', count(*) = 0 from public.prices where name = 't-black beans';
insert into results select 'outsider sees no receipts of theirs', count(*) = 0 from public.receipts where book = 'household:t-house';
with u as (update public.prices set price = 0 where name = 't-black beans' returning 1)
insert into results select 'outsider cannot update their price', count(*) = 0 from u;
with d as (delete from public.prices where name = 't-black beans' returning 1)
insert into results select 'outsider cannot delete their price', count(*) = 0 from d;
insert into public.prices (name, price) values ('t-cat milk', 3.48);
insert into results select 'outsider can keep her own prices', count(*) = 1 from public.prices where name = 't-cat milk';
reset role;

-- Signed-out visitors see nothing.
select set_config('request.jwt.claims', '{"role":"anon"}', true);
set local role anon;
insert into results select 'signed out sees no prices', count(*) = 0 from public.prices;
insert into results select 'signed out sees no receipts', count(*) = 0 from public.receipts;
reset role;

select name, ok from results;
rollback;
