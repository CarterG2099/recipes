-- shopping_stores_rls.sql — checks the stores and remembered-food policies
-- against real RLS: a household shares its stores and choices, nobody else
-- sees or changes them, and visitors get nothing.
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

-- Ann adds Costco and says eggs come from there and vanilla is usually in.
select set_config('request.jwt.claims', '{"email":"t-ann@test.invalid","role":"authenticated"}', true);
set local role authenticated;
insert into public.shopping_stores (name) values ('Costco');
insert into public.shopping_foods (food, store) values ('egg', 'Costco');
insert into public.shopping_foods (food, usually_have) values ('vanilla extract', true);
insert into results select 'store lands in the household book',
    (select book from public.shopping_stores) = 'household:t-house';
insert into results select 'foods land in the household book',
    (select count(*) from public.shopping_foods where book = 'household:t-house') = 2;
do $$
begin
    insert into public.shopping_stores (name) values ('Costco');
    insert into results values ('a store is named once', false);
exception when unique_violation then
    insert into results values ('a store is named once', true);
end $$;
do $$
begin
    insert into public.shopping_foods (book, food) values ('t-cat@test.invalid', 'egg');
    insert into results values ('cannot write another book''s foods', false);
exception when insufficient_privilege then
    insert into results values ('cannot write another book''s foods', true);
end $$;
do $$
begin
    insert into public.shopping_stores (book, name) values ('t-cat@test.invalid', 'Sneaky');
    insert into results values ('cannot add another book''s store', false);
exception when insufficient_privilege then
    insert into results values ('cannot add another book''s store', true);
end $$;
reset role;

-- Ben, same household, sees and changes them.
select set_config('request.jwt.claims', '{"email":"t-ben@test.invalid","role":"authenticated"}', true);
set local role authenticated;
insert into results select 'household member sees the store', count(*) = 1 from public.shopping_stores;
with u as (update public.shopping_foods set store = null where food = 'egg' returning 1)
insert into results select 'household member can change a food', count(*) = 1 from u;
reset role;

-- Cat, no household, sees and touches none of it.
select set_config('request.jwt.claims', '{"email":"t-cat@test.invalid","role":"authenticated"}', true);
set local role authenticated;
insert into results select 'outsider sees no stores', count(*) = 0 from public.shopping_stores;
insert into results select 'outsider sees no foods', count(*) = 0 from public.shopping_foods;
with d as (delete from public.shopping_stores returning 1)
insert into results select 'outsider cannot delete their stores', count(*) = 0 from d;
reset role;

-- Signed-out visitors can't read either table.
select set_config('request.jwt.claims', '{"role":"anon"}', true);
set local role anon;
do $$
begin
    perform 1 from public.shopping_stores;
    insert into results values ('visitors cannot read stores', false);
exception when insufficient_privilege then
    insert into results values ('visitors cannot read stores', true);
end $$;
do $$
begin
    perform 1 from public.shopping_foods;
    insert into results values ('visitors cannot read foods', false);
exception when insufficient_privilege then
    insert into results values ('visitors cannot read foods', true);
end $$;
reset role;

select * from results;
rollback;
