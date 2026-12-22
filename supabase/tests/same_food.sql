-- same_food.sql — checks public.food_canon makes the same pairs alike as
-- costs.js sameFoodKey (tests/costs.test.mjs SAME_FOOD / NOT_SAME_FOOD), and
-- that a price under one wording keeps the other from being looked up again.
--
-- Run it in the SQL editor (or via the Supabase MCP execute_sql) as postgres.
-- Everything happens inside one transaction that is rolled back, so it leaves
-- the live data untouched. A passing run is all ok = true.

begin;

create temp table results (name text, ok boolean) on commit drop;

insert into results select 'same: ' || a || ' = ' || b, public.food_canon(a) = public.food_canon(b) from (values
    ('plain fat-free greek yogurt', 'plain nonfat greek yogurt'),
    ('fat free milk', 'nonfat milk'),
    ('non-fat cottage cheese', 'nonfat cottage cheese'),
    ('skim milk', 'nonfat milk'),
    ('2% milk', 'reduced fat milk'),
    ('1% milk', 'low fat milk'),
    ('low-fat cottage cheese', 'low fat cottage cheese'),
    ('reduced-fat feta', 'reduced fat feta')) v(a, b);
insert into results select 'not same: ' || a || ' / ' || b, public.food_canon(a) <> public.food_canon(b) from (values
    ('milk', 'nonfat milk'),
    ('whole milk', '2% milk'),
    ('2% milk', '1% milk'),
    ('reduced fat milk', 'low fat milk'),
    ('skim milk', 'skim mozzarella'),
    ('2% cottage cheese', 'reduced fat cottage cheese')) v(a, b);

insert into public.allowed_emails (email, is_admin, household) values ('t-ann@test.invalid', false, 't-house');
delete from public.price_lookup_books;
insert into public.price_lookup_books (book, store_id) values ('household:t-house', '1');
insert into public.recipes (title, ingredients, instructions, created_by, ingredient_items) values
    ('t-one', '["1 cup fat-free yogurt","1 cup 2% milk"]', '[]', 't-ann@test.invalid',
     '[{"name":"fat-free yogurt"},{"name":"2% milk"}]');
insert into public.prices (book, name, size, price, store, source, seen_on, ingredient_key) values
    ('household:t-house', 't-tub', '32 oz', 3, 'Walmart', 'serpapi', current_date, 'nonfat yogurt');
insert into results select 'a looked-up price in other words keeps a food from waiting',
    (select array_agg(ingredient_key) from public.price_lookup_waiting(array['Walmart'])) = array['2% milk'];

select name, ok from results;
rollback;
