-- recipe_prices.sql — checks that recipe_prices() hands a recipe's page the
-- prices of the recipe owner's book, and only to someone who may edit it.
--
-- Run it in the SQL editor (or via the Supabase MCP execute_sql) as postgres.
-- Everything happens inside one transaction that is rolled back, with made-up
-- @test.invalid editors, so it leaves the live data untouched. The last SELECT
-- lists every case; a passing run is all ok = true.

begin;

insert into public.allowed_emails (email, is_admin, household) values
    ('t-ann@test.invalid', false, 't-house'),
    ('t-ben@test.invalid', false, 't-house'),
    ('t-cat@test.invalid', false, null),
    ('t-dan@test.invalid', true, null);

insert into public.prices (book, name, size, price, ingredient_key) values
    ('household:t-house', 't-Chicken Breast', 'per lb', 3.00, 't-chicken breast'),
    ('household:t-house', 't-Frozen Corn', '12 oz', 1.24, null),
    ('t-cat@test.invalid', 't-Cat Corn', '12 oz', 1.00, null);

insert into public.recipes (title, created_by) values ('t-chili', 't-ben@test.invalid');

create temp table results (name text, ok boolean) on commit drop;
grant insert, select on results to authenticated, anon;
create temp table rid on commit drop as select id from public.recipes where title = 't-chili';
grant select on rid to authenticated, anon;

-- Ann, same household as the owner: their book, hers to change.
select set_config('request.jwt.claims', '{"email":"t-ann@test.invalid","role":"authenticated"}', true);
set local role authenticated;
insert into results select 'household member: own book',
    (public.recipe_prices((select id from rid))->>'own')::boolean;
insert into results select 'household member: the household''s prices, by name',
    (select array_agg(e->>'name' order by ord)
       from jsonb_array_elements(public.recipe_prices((select id from rid))->'prices') with ordinality t(e, ord))
    = array['t-Chicken Breast', 't-Frozen Corn'];
insert into results select 'the food link comes with each price',
    public.recipe_prices((select id from rid))->'prices'->0->>'ingredient_key' = 't-chicken breast';
-- Linking a price to a food is an ordinary update of her own book.
with u as (update public.prices set ingredient_key = 't-frozen corn' where name = 't-Frozen Corn' returning 1)
insert into results select 'household member can link a price to a food', count(*) = 1 from u;
reset role;

-- Cat can't edit Ben's recipe: nothing.
select set_config('request.jwt.claims', '{"email":"t-cat@test.invalid","role":"authenticated"}', true);
set local role authenticated;
insert into results select 'someone who can''t edit it gets nothing', public.recipe_prices((select id from rid)) is null;
reset role;

-- Dan, an admin, sees the owner's book, but it isn't his.
select set_config('request.jwt.claims', '{"email":"t-dan@test.invalid","role":"authenticated"}', true);
set local role authenticated;
insert into results select 'admin: the owner''s prices', jsonb_array_length(public.recipe_prices((select id from rid))->'prices') = 2;
insert into results select 'admin: not his own book', not (public.recipe_prices((select id from rid))->>'own')::boolean;
reset role;

-- Signed out: not allowed to call it at all.
select set_config('request.jwt.claims', '{"role":"anon"}', true);
set local role anon;
do $$
begin
    perform public.recipe_prices((select id from rid));
    insert into results values ('signed out cannot call it', false);
exception when insufficient_privilege then
    insert into results values ('signed out cannot call it', true);
end $$;
reset role;

-- Signed in: price_book_of() can't be called directly, so it can't tell
-- whether an email is on the list.
select set_config('request.jwt.claims', '{"email":"t-dan@test.invalid","role":"authenticated"}', true);
set local role authenticated;
do $$
begin
    perform public.price_book_of('t-dan@test.invalid');
    insert into results values ('signed in cannot call price_book_of', false);
exception when insufficient_privilege then
    insert into results values ('signed in cannot call price_book_of', true);
end $$;
reset role;

-- The stored costs are gone.
insert into results select 'no cost columns on recipes', not exists (
    select 1 from information_schema.columns where table_schema = 'public' and table_name = 'recipes'
       and column_name in ('price_picks', 'ingredient_costs', 'cost_total'));
insert into results select 'no cost triggers', not exists (
    select 1 from pg_trigger where tgname in ('recipes_fill_costs', 'prices_refresh_costs'));

select name, ok from results;
rollback;
