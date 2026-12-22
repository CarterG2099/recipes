-- price_lookup.sql — checks which foods wait for a Walmart or Smith's lookup,
-- saving what was found, and that rows for one product stay in step.
--
-- Run it in the SQL editor (or via the Supabase MCP execute_sql) as postgres.
-- Everything happens inside one transaction that is rolled back, with made-up
-- @test.invalid editors, so it leaves the live data untouched. The last SELECT
-- lists every case; a passing run is all ok = true.

begin;

insert into public.allowed_emails (email, is_admin, household) values
    ('t-ann@test.invalid', false, 't-house'),
    ('t-cat@test.invalid', false, null);
delete from public.price_lookup_books;
insert into public.price_lookup_books (book, store_id) values ('household:t-house', '1');
insert into public.recipes (title, ingredients, instructions, created_by, ingredient_items) values
    ('t-one', '["1 tsp vanilla","salt","2 Chicken  Breasts"]', '[]', 't-ann@test.invalid',
     '[{"name":"vanilla","staple":false},{"name":"salt","staple":true},{"name":"Chicken  Breast"}]'),
    ('t-two', '["1 tbsp vanilla","vanilla extract"]', '[]', 't-ann@test.invalid', '[{"name":"vanilla"},{"name":"vanilla extract"}]'),
    ('t-cats', '["1 plum"]', '[]', 't-cat@test.invalid', '[{"name":"plum"}]');
insert into public.prices (book, name, size, price, store, seen_on, ingredient_key) values
    ('household:t-house', 't-tray', '5 lb', 12, 'Walmart', '2026-01-02', 'chicken breast'),
    ('household:t-house', 't-guess', '2 oz', 5, 'Estimate', '2026-01-01', 'vanilla'),
    ('household:t-house', 't-Extract', '2 OZ', 3, 'Walmart', '2026-01-01', null);

create temp table results (name text, ok boolean) on commit drop;
grant insert, select on results to authenticated, anon;

insert into results select 'waits: own book, no staples, each food once',
    (select array_agg(ingredient_key order by ingredient_key) from public.price_lookup_waiting(array['Walmart'])) = array['chicken breast', 'vanilla', 'vanilla extract'];
insert into results select 'every recipe''s wording comes along',
    (select lines from public.price_lookup_waiting(array['Walmart']) where ingredient_key = 'vanilla') = '["1 tbsp vanilla", "1 tsp vanilla"]'::jsonb;

-- vanilla extract has no price at all, so it goes first though its recipe is later.
insert into results select 'foods with no price wait first',
    (select array_agg(ingredient_key) from public.price_lookup_waiting(array['Walmart'])) = array['vanilla extract', 'chicken breast', 'vanilla'];
create temp table c0 on commit drop as select * from public.price_lookup_claim(array['Walmart']);
insert into results select 'and are claimed first', (select ingredient_key from c0) = 'vanilla extract';
create temp table c1 on commit drop as select * from public.price_lookup_claim(array['Walmart']);
create temp table c2 on commit drop as select * from public.price_lookup_claim(array['Walmart']);
insert into results select 'claim brings the real product chosen', (select product_name from c1 where ingredient_key = 'chicken breast') = 't-tray';
insert into results select 'a guess is not a chosen product', (select count(*) = 1 from c2 where ingredient_key = 'vanilla' and product_name is null);
insert into results select 'claimed foods stop waiting', count(*) = 0 from public.price_lookup_waiting(array['Walmart']);
update public.price_lookups set looked_at = now() - interval '11 minutes';
insert into results select 'an unfinished one waits again', count(*) = 3 from public.price_lookup_waiting(array['Walmart']);
update public.price_lookups set tries = 3 where ingredient_key <> 'vanilla extract';
insert into results select 'three tries is enough', count(*) = 1 from public.price_lookup_waiting(array['Walmart']);

select public.price_lookup_save('household:t-house', 'Walmart', 'chicken breast', 't-Tray', 'per lb', 2.67);
insert into results select 'saving updates the chosen product',
    count(*) = 1 and bool_and(name = 't-Tray' and size = 'per lb' and price = 2.67 and source = 'serpapi' and seen_on = current_date)
    from public.prices where book = 'household:t-house' and ingredient_key = 'chicken breast';

select public.price_lookup_save('household:t-house', 'Walmart', 'vanilla', 't-extract', '2 oz', 4);
insert into results select 'saving takes over the same unlinked item',
    count(*) = 1 and bool_and(ingredient_key = 'vanilla' and price = 4) from public.prices where lower(name) = 't-extract';
insert into results select 'the guess is kept, unlinked', count(*) = 1 from public.prices where name = 't-guess' and ingredient_key is null;

insert into public.price_lookups (book, ingredient_key) values ('household:t-house', 'vanilla extract') on conflict do nothing;
select public.price_lookup_save('household:t-house', 'Walmart', 'vanilla extract', 't-extract', '2 oz', 4.5);
insert into results select 'one product, two foods, one price',
    array_agg(ingredient_key || price order by ingredient_key) = array['vanilla4.50', 'vanilla extract4.50'] from public.prices where lower(name) = 't-extract';
insert into results select 'settled foods do not wait', count(*) = 0 from public.price_lookup_waiting(array['Walmart']);

-- As Ann, on the site.
select set_config('request.jwt.claims', '{"email":"t-ann@test.invalid","role":"authenticated"}', true);
set local role authenticated;
update public.prices set price = 5 where lower(name) = 't-extract' and ingredient_key = 'vanilla';
insert into results select 'editing one row changes both', count(*) = 2 from public.prices where lower(name) = 't-extract' and price = 5;
do $$
begin
    insert into public.prices (name, size, price) values ('T-EXTRACT', '2 oz', 1);
    insert into results values ('adding it again by hand is refused', false);
exception when unique_violation then
    insert into results values ('adding it again by hand is refused', true);
end $$;
update public.prices set ingredient_key = null where ingredient_key = 'vanilla';
update public.prices set ingredient_key = null where ingredient_key = 'vanilla extract';
insert into results select 'unlinking both leaves one', count(*) = 1 from public.prices where lower(name) = 't-extract';
insert into results select 'an editor knows their store', public.my_walmart_store() = '1';
insert into results select 'the lookup tables are hidden',
    (select count(*) from public.price_lookups) + (select count(*) from public.price_lookup_books) = 0;
do $$
begin
    perform public.price_lookup_save('household:t-house', 'Walmart', 'x', 'x', 'x', 1);
    insert into results values ('only the server can save lookups', false);
exception when insufficient_privilege then
    insert into results values ('only the server can save lookups', true);
end $$;
reset role;

select set_config('request.jwt.claims', '{"email":"t-cat@test.invalid","role":"authenticated"}', true);
set local role authenticated;
insert into results select 'a book without a store has none', public.my_walmart_store() is null;
reset role;

delete from public.price_lookups;
insert into results select 'forgotten ones wait, unless already linked to a looked-up price',
    array_agg(ingredient_key order by ingredient_key) = array['vanilla', 'vanilla extract'] from public.price_lookup_waiting(array['Walmart']);
update public.price_lookup_books set paused_until = now() + interval '1 hour';
insert into results select 'nothing waits while paused', count(*) = 0 from public.price_lookup_waiting(array['Walmart']);

-- Refreshing. Ann's house and Cat shop at one store; both use one product.
update public.price_lookup_books set paused_until = null;
insert into public.price_lookup_books (book, store_id) values ('t-cat@test.invalid', '1');
delete from public.prices where book in ('household:t-house', 't-cat@test.invalid');
insert into public.prices (book, name, size, price, store, source, seen_on, ingredient_key) values
    ('household:t-house', 't-Extract', '2 oz', 3, 'Walmart', 'serpapi', current_date - 40, 'vanilla'),
    ('household:t-house', 't-extract', '2 oz', 3, 'Walmart', 'serpapi', current_date - 40, 'vanilla extract'),
    ('t-cat@test.invalid', 't-EXTRACT', '2 OZ', 3, 'Walmart', 'serpapi', current_date - 35, 'plum'),
    ('household:t-house', 't-recent', '1 lb', 3, 'Walmart', 'serpapi', current_date - 30, 'chicken breast'),
    ('household:t-house', 't-unused', '1 lb', 3, 'Walmart', 'serpapi', current_date - 90, 'no recipe has this'),
    ('household:t-house', 't-receipt', '1 lb', 3, 'Walmart', null, current_date - 90, 'salmon');
insert into results select 'due: one product for both books, not recent, unused or from a receipt',
    count(*) = 1 and bool_and(lower(name) = 't-extract' and store_id = '1') from public.price_refresh_due(array['Walmart']);
update public.price_lookup_books set refresh_paused_until = now() + interval '1 hour';
insert into results select 'nothing is due while refreshing is paused', count(*) = 0 from public.price_refresh_due(array['Walmart']);
update public.price_lookup_books set refresh_paused_until = null;
create temp table r1 on commit drop as select * from public.price_refresh_claim(array['Walmart']);
insert into results select 'claiming gives the product, then it is not due', (select count(*) from r1) = 1 and not exists (select 1 from public.price_refresh_due(array['Walmart']));
update public.prices set checked_on = current_date - 11 where lower(name) = 't-extract';
insert into results select 'a miss is due again after 10 days', count(*) = 1 from public.price_refresh_due(array['Walmart']);
select public.price_refresh_save(store, store_id, name, size, 3.5) from r1;
insert into results select 'one refresh updates every row of it, in both books', count(*) = 3
    from public.prices where lower(name) = 't-extract' and price = 3.5 and seen_on = current_date;
insert into results select 'and nothing else', count(*) = 3 from public.prices
    where name in ('t-recent', 't-unused', 't-receipt') and price = 3 and seen_on < current_date;

-- Smith's: a book with one picked looks its foods up there too, on their own.
delete from public.prices where book = 'household:t-house';
delete from public.price_lookups;
update public.price_lookup_books set kroger_location = '70100' where book = 'household:t-house';
update public.price_lookup_books set paused_until = now() + interval '1 hour';
insert into results select 'Walmart''s pause leaves Smith''s looking',
    (select count(*) from public.price_lookup_waiting(array['Walmart'])) = 0 and (select count(*) from public.price_lookup_waiting(array['Smith''s'])) = 3;
update public.price_lookup_books set paused_until = null, smiths_paused_until = now() + interval '1 hour';
insert into results select 'and Smith''s own pause leaves Walmart looking',
    (select count(*) from public.price_lookup_waiting(array['Walmart'])) > 0 and (select count(*) from public.price_lookup_waiting(array['Smith''s'])) = 0;
update public.price_lookup_books set smiths_paused_until = null;
insert into results select 'Smith''s waits for its own foods, with its store',
    array_agg(ingredient_key || '@' || store_id order by ingredient_key) = array['chicken breast@70100', 'vanilla@70100', 'vanilla extract@70100']
    from public.price_lookup_waiting(array['Smith''s']);
insert into results select 'a book without a Smith''s has no Smith''s lookups',
    not exists (select 1 from public.price_lookup_waiting(array['Smith''s']) where book = 't-cat@test.invalid');
create temp table k1 on commit drop as select * from public.price_lookup_claim(array['Smith''s']);
insert into results select 'claiming for Smith''s leaves Walmart waiting',
    (select store from k1) = 'Smith''s'
    and (select count(*) from public.price_lookup_waiting(array['Walmart']) where book = 'household:t-house') = 3;
select public.price_lookup_save('household:t-house', 'Walmart', 'chicken breast', 't-wm', '1 lb', 3);
select public.price_lookup_save('household:t-house', 'Smith''s', 'chicken breast', 't-sm', '1 lb', 2.5);
insert into results select 'a food keeps a looked-up price at each store',
    array_agg(store || ':' || source || ':' || price order by store) = array['Smith''s:kroger:2.50', 'Walmart:serpapi:3.00']
    from public.prices where book = 'household:t-house' and ingredient_key = 'chicken breast';
select public.price_lookup_save('household:t-house', 'Smith''s', 'chicken breast', 't-sm2', '1 lb', 2.4);
insert into results select 'a new Smith''s find replaces only the Smith''s price',
    array_agg(name || ':' || price order by store) = array['t-sm2:2.40', 't-wm:3.00']
    from public.prices where book = 'household:t-house' and ingredient_key = 'chicken breast';
insert into results select 'found at a store, it stops waiting there only',
    not exists (select 1 from public.price_lookup_waiting(array['Smith''s']) where ingredient_key = 'chicken breast')
    and not exists (select 1 from public.price_lookup_waiting(array['Walmart']) where ingredient_key = 'chicken breast' and book = 'household:t-house');
update public.prices set seen_on = current_date - 40 where book = 'household:t-house';
insert into results select 'refreshing is per store',
    (select array_agg(name) from public.price_refresh_due(array['Smith''s'])) = array['t-sm2']
    and (select array_agg(name) from public.price_refresh_due(array['Walmart'])) = array['t-wm'];
update public.price_lookup_books set refresh_paused_until = now() + interval '1 hour';
insert into results select 'Walmart''s refresh pause leaves Smith''s due',
    (select count(*) from public.price_refresh_due(array['Walmart'])) = 0 and (select count(*) from public.price_refresh_due(array['Smith''s'])) = 1;
update public.price_lookup_books set refresh_paused_until = null, smiths_refresh_paused_until = now() + interval '1 hour';
insert into results select 'and Smith''s own pause leaves Walmart due',
    (select count(*) from public.price_refresh_due(array['Walmart'])) = 1 and (select count(*) from public.price_refresh_due(array['Smith''s'])) = 0;
update public.price_lookup_books set smiths_refresh_paused_until = null;
select public.price_refresh_save('Smith''s', '70100', 't-sm2', '1 lb', 2.2);
insert into results select 'a Smith''s refresh leaves Walmart''s price alone',
    array_agg(price order by store) = array[2.20, 3.00]::numeric[] from public.prices where book = 'household:t-house' and ingredient_key = 'chicken breast';

select name, ok from results;
rollback;
