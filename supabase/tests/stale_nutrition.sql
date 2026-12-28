-- stale_nutrition.sql — checks that changing a recipe's ingredients without
-- new numbers clears its nutrition, and that everything else keeps it.
--
-- Run it in the SQL editor (or via the Supabase MCP execute_sql) as postgres.
-- Everything happens inside one transaction that is rolled back, so it leaves
-- the live data untouched. The last SELECT lists every case; a passing run is
-- all ok = true.

begin;

insert into public.recipes (title, ingredients, instructions, created_by, servings, servings_count,
                            calories, protein_g, carbs_g, fat_g, fiber_g, sodium_mg, nutrition_source, nutrition_updated_at)
select t, '["1 cup rice"]', '[]', 't-ann@test.invalid', '4', 4, 300, 6, 60, 1.5, 2, 400, src, '2026-01-01'
from (values ('t-new-lines', 'ingredients'), ('t-new-numbers', 'gemini'), ('t-same-lines', 'manual'),
             ('t-servings', 'lookup'), ('t-just-numbers', 'ingredients'), ('t-typed', 'manual')) v(t, src);
insert into public.recipes (title, ingredients, instructions, created_by) values ('t-none', '["1 egg"]', '[]', 't-ann@test.invalid');

create temp table results (name text, ok boolean) on commit drop;

-- New lines, the same numbers (as the site and the connector send them): cleared.
update public.recipes set ingredients = '["2 cups rice"]', calories = 300, protein_g = 6, carbs_g = 60, fat_g = 1.5, fiber_g = 2, sodium_mg = 400
  where title = 't-new-lines';
insert into results select 'new lines without new numbers clear them', (
  select calories is null and protein_g is null and carbs_g is null and fat_g is null and fiber_g is null and sodium_mg is null
     and nutrition_source is null and nutrition_updated_at > '2026-01-02' and servings_count = 4
  from public.recipes where title = 't-new-lines');

-- New lines with new numbers (Re-estimate, then save): kept.
update public.recipes set ingredients = '["2 cups rice"]', calories = 600, protein_g = 12 where title = 't-new-numbers';
insert into results select 'new lines with new numbers keep them', (
  select calories = 600 and protein_g = 12 and carbs_g = 60 and nutrition_source = 'gemini' from public.recipes where title = 't-new-numbers');

-- One new number typed in with the new lines: kept, all of them.
update public.recipes set ingredients = '["2 cups rice"]', sodium_mg = 450 where title = 't-typed';
insert into results select 'a number typed in with new lines keeps the numbers', (
  select calories = 300 and sodium_mg = 450 from public.recipes where title = 't-typed');

-- Saving the same lines again: kept.
update public.recipes set ingredients = '["1 cup rice"]', title = 't-same-lines' where title = 't-same-lines';
insert into results select 'the same lines saved again keep them', (
  select calories = 300 and nutrition_source = 'manual' from public.recipes where title = 't-same-lines');

-- Other columns only: kept.
update public.recipes set servings = '8', servings_count = 8, calories = 150 where title = 't-servings';
update public.recipes set notes = 'yum' where title = 't-servings';
insert into results select 'servings and other changes keep them', (
  select calories = 150 and nutrition_source = 'lookup' from public.recipes where title = 't-servings');

-- Plates writing numbers only (set_recipe_nutrition): kept.
update public.recipes set calories = 320, nutrition_source = 'ingredients' where title = 't-just-numbers';
insert into results select 'numbers written alone are kept', (
  select calories = 320 from public.recipes where title = 't-just-numbers');

-- No numbers to begin with: nothing stamped.
update public.recipes set ingredients = '["2 eggs"]' where title = 't-none';
insert into results select 'a recipe without numbers is left as it is', (
  select calories is null and nutrition_updated_at is null from public.recipes where title = 't-none');

select name, ok from results order by name;
rollback;
