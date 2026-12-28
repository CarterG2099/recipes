-- serving_label.sql — checks that a recipe's serving weight (serving_grams)
-- and the rest of its label (label_nutrients) stay true however it is saved:
-- new ingredients clear them, new servings alone scale them, and an update
-- that gives new ones keeps those. label_nutrients must be an object.
--
-- Run it in the SQL editor (or via the Supabase MCP execute_sql) as postgres.
-- Everything happens inside one transaction that is rolled back, so it leaves
-- the live data untouched. A passing run is all ok = true.

begin;

create temp table results (name text, ok boolean) on commit drop;

insert into public.recipes (title, ingredients, servings_count, serving_grams, label_nutrients, created_by)
values ('t-label', '["1 cup rice"]', 4, 300, '{"saturated_fat_g": 2, "calcium_mg": 81, "sugars_g": null}', 't-ann@test.invalid');

update public.recipes set servings_count = 6 where title = 't-label';
insert into results select 'new servings scale the weight', (select serving_grams from public.recipes where title = 't-label') = 200;
insert into results select 'new servings scale the label, unknown left unknown',
    (select label_nutrients from public.recipes where title = 't-label') = '{"saturated_fat_g": 1.3, "calcium_mg": 54.0, "sugars_g": null}'::jsonb;

update public.recipes set title = 't-label', notes = 'tweak' where title = 't-label';
insert into results select 'other changes leave them alone', (select serving_grams from public.recipes where title = 't-label') = 200;

update public.recipes set servings_count = 3, serving_grams = 410, label_nutrients = '{"iron_mg": 1}' where title = 't-label';
insert into results select 'new ones given with the servings are kept',
    (select serving_grams = 410 and label_nutrients = '{"iron_mg": 1}'::jsonb from public.recipes where title = 't-label');

update public.recipes set servings_count = null where title = 't-label';
insert into results select 'servings no longer known: unknown',
    (select serving_grams is null and label_nutrients is null from public.recipes where title = 't-label');

update public.recipes set servings_count = 4, serving_grams = 300, label_nutrients = '{"iron_mg": 1}' where title = 't-label';
update public.recipes set ingredients = '["2 cups rice"]' where title = 't-label';
insert into results select 'new ingredients clear them',
    (select serving_grams is null and label_nutrients is null from public.recipes where title = 't-label');

update public.recipes set ingredients = '["3 cups rice"]', serving_grams = 500, label_nutrients = '{"iron_mg": 2}' where title = 't-label';
insert into results select 'new ingredients with new ones keep those',
    (select serving_grams = 500 and label_nutrients = '{"iron_mg": 2}'::jsonb from public.recipes where title = 't-label');

do $$
begin
    update public.recipes set label_nutrients = '[1, 2]' where title = 't-label';
    insert into results values ('a label that isn''t an object is refused', false);
exception when check_violation then
    insert into results values ('a label that isn''t an object is refused', true);
end $$;

select name, ok from results;
rollback;
