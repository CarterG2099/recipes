-- recipe_costs.sql — checks that recipe costs are worked out from the owner's
-- price book and kept up to date as prices change.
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

-- Ann's household's prices, and one of Cat's that must never be used for them.
insert into public.prices (book, name, size, price) values
    ('household:t-house', 't-Chicken Breast', 'per lb', 3.00),
    ('household:t-house', 't-Great Northern Beans', '15 oz can', 0.90),
    ('household:t-house', 't-Cottage Cheese 1%', '24 oz', 3.48),
    ('household:t-house', 't-Yellow Onions', '3 lb bag', 2.97),
    ('household:t-house', 't-Limes', 'each', 0.25),
    ('household:t-house', 't-Whole Milk', '1 gal', 3.20),
    ('t-cat@test.invalid', 't-Frozen Corn', '12 oz', 1.00);

-- Ben adds a recipe; ingredient names carry the t- prefix so only these test
-- prices can match them.
insert into public.recipes (title, created_by, ingredients, ingredient_items) values
    ('t-chili', 't-ben@test.invalid',
     '["2 lb chicken breast","2 cans (15 oz) great northern beans","1 cup cottage cheese","1 onion","1 lime","1 cup frozen corn","1 tsp salt","2 cups whole milk","Fresh herbs:"]',
     '[{"qty":2,"unit":"lb","size":null,"name":"t-chicken breast","staple":false},
       {"qty":2,"unit":"can","size":{"qty":15,"unit":"oz"},"name":"t-great northern bean","staple":false},
       {"qty":1,"unit":"cup","size":null,"name":"t-cottage cheese","staple":false},
       {"qty":1,"unit":null,"size":null,"name":"t-onion","staple":false},
       {"qty":1,"unit":null,"size":null,"name":"t-lime","staple":false},
       {"qty":1,"unit":"cup","size":null,"name":"t-frozen corn","staple":false},
       {"qty":1,"unit":"tsp","size":null,"name":"salt","staple":true},
       {"qty":2,"unit":"cup","size":null,"name":"t-whole milk","staple":false},
       null]');

create temp table results (name text, ok boolean) on commit drop;
create temp view chili as select ingredient_costs c, cost_total t from public.recipes where title = 't-chili';

insert into results select 'per lb: 2 lb at $3/lb is $6', (select c->0->>'cost' from chili) = '6.00';
insert into results select 'cans by weight: 2 × 15 oz from a 15 oz can is 2 cans', (select c->1->>'cost' from chili) = '1.80';
insert into results select 'a cup from a 24 oz tub is an estimate', (select (c->2->>'cost')::numeric between 1.15 and 1.25 and (c->2->>'estimate')::boolean from chili);
insert into results select 'an onion from a 3 lb bag by its typical weight', (select (c->3->>'cost')::numeric between 0.20 and 0.30 and (c->3->>'estimate')::boolean from chili);
insert into results select 'a lime sold each', (select c->4->>'cost' from chili) = '0.25';
insert into results select 'another household''s prices are not used', (select c->5->>'price_id' is null and c->5->>'cost' is null from chili);
insert into results select 'staples are not priced', (select c->6 = '{"staple": true}'::jsonb from chili);
insert into results select 'cups from a gallon', (select c->7->>'cost' from chili) = '0.40';
insert into results select 'a line with no ingredient is null', (select jsonb_typeof(c->8) = 'null' from chili);
insert into results select 'one entry per line', (select jsonb_array_length(c) = 9 from chili);
insert into results select 'the total adds up what was priced',
    (select t = (select sum((x->>'cost')::numeric) from jsonb_array_elements(c) x where x->>'cost' is not null) from chili);

-- A price changes: the recipe follows.
update public.prices set price = 4.00 where name = 't-Chicken Breast';
insert into results select 'a changed price updates the line', (select c->0->>'cost' from chili) = '8.00';
-- A cheaper chicken arrives: the shorter name wins the automatic match.
insert into public.prices (book, name, size, price) values ('household:t-house', 't-Chicken Breast Value Pack', 'per lb', 2.00);
insert into results select 'a longer name does not steal the match', (select c->0->>'cost' from chili) = '8.00';

-- Picking a different item, and "no price".
update public.recipes set price_picks = jsonb_build_object('t-chicken breast',
    (select id from public.prices where name = 't-Chicken Breast Value Pack'), 't-lime', null)
  where title = 't-chili';
insert into results select 'a hand-picked item is used', (select c->0->>'cost' = '4.00' and not (c->0->>'auto')::boolean from chili);
insert into results select '"no price" leaves the line out', (select c->4 = '{"none": true}'::jsonb from chili);
-- The picked item is removed: back to matching by name.
delete from public.prices where name = 't-Chicken Breast Value Pack';
insert into results select 'a removed pick falls back to the automatic match', (select c->0->>'cost' = '8.00' and (c->0->>'auto')::boolean from chili);

-- Ingredients edited: costs follow the new list.
update public.recipes set ingredient_items = '[{"qty":1,"unit":"lb","size":null,"name":"t-chicken breast","staple":false}]'
  where title = 't-chili';
insert into results select 'editing the ingredients reprices them', (select c->0->>'cost' = '4.00' and t = 4.00 and jsonb_array_length(c) = 1 from chili);

-- Nothing priceable: no total.
delete from public.prices where book = 'household:t-house';
insert into results select 'with nothing priced the total is empty', (select t is null and c->0->>'price_id' is null from chili);

select name, ok from results;

rollback;
