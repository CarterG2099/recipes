-- shopping_list_rls.sql — checks the shopping list policies against real RLS:
-- a household shares one list, nobody else sees or changes it.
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
insert into public.recipes (title, ingredients, instructions, created_by) values
    ('t-dip', '["1 can beans"]', '[]', 't-ann@test.invalid'),
    ('t-cats', '["1 plum"]', '[]', 't-cat@test.invalid');

create temp table results (name text, ok boolean) on commit drop;
grant insert, select on results to authenticated, anon;
create temp table ids as select id, title from public.recipes where title in ('t-dip', 't-cats');
grant select on ids to authenticated, anon;

-- Ann puts the dip on the list and ticks something off: both in the household's book.
select set_config('request.jwt.claims', '{"email":"t-ann@test.invalid","role":"authenticated"}', true);
set local role authenticated;
insert into public.shopping_list_recipes (recipe_id, times) select id, 2 from ids where title = 't-dip';
insert into public.shopping_list_items (item, checked) values ('bean|count:can', true);
insert into public.shopping_list_items (item, name) values ('extra:paper towels', 'paper towels');
insert into results select 'recipe lands in the household book',
    (select book from public.shopping_list_recipes) = 'household:t-house';
insert into results select 'item lands in the household book',
    (select count(*) from public.shopping_list_items where book = 'household:t-house') = 2;
do $$
begin
    insert into public.shopping_list_items (book, item) values ('t-cat@test.invalid', 't-sneaky');
    insert into results values ('cannot add to another book''s list', false);
exception when insufficient_privilege then
    insert into results values ('cannot add to another book''s list', true);
end $$;
do $$
begin
    insert into public.shopping_list_recipes (recipe_id) select id from ids where title = 't-dip';
    insert into results values ('a recipe is on the list once', false);
exception when unique_violation then
    insert into results values ('a recipe is on the list once', true);
end $$;
reset role;

-- Ben, same household, sees Ann's list and changes it.
select set_config('request.jwt.claims', '{"email":"t-ben@test.invalid","role":"authenticated"}', true);
set local role authenticated;
insert into results select 'household member sees the recipe', count(*) = 1 from public.shopping_list_recipes;
insert into results select 'household member sees the ticks', count(*) = 2 from public.shopping_list_items;
with u as (update public.shopping_list_items set checked = false where item = 'bean|count:can' returning 1)
insert into results select 'household member can untick', count(*) = 1 from u;
with u as (update public.shopping_list_recipes set times = 1.5 returning 1)
insert into results select 'household member can change the batch', count(*) = 1 from u;
reset role;

-- Cat, no household, has her own list and cannot see or touch theirs.
select set_config('request.jwt.claims', '{"email":"t-cat@test.invalid","role":"authenticated"}', true);
set local role authenticated;
insert into results select 'outsider sees none of their recipes', count(*) = 0 from public.shopping_list_recipes;
insert into results select 'outsider sees none of their items', count(*) = 0 from public.shopping_list_items;
with d as (delete from public.shopping_list_items returning 1)
insert into results select 'outsider cannot delete their items', count(*) = 0 from d;
insert into public.shopping_list_recipes (recipe_id) select id from ids where title = 't-cats';
insert into results select 'outsider keeps her own list', count(*) = 1 from public.shopping_list_recipes;
reset role;

-- Signed-out visitors see nothing and can't write.
select set_config('request.jwt.claims', '{"role":"anon"}', true);
set local role anon;
do $$
begin
    perform 1 from public.shopping_list_recipes;
    insert into results values ('visitors cannot read the list', false);
exception when insufficient_privilege then
    insert into results values ('visitors cannot read the list', true);
end $$;
reset role;

-- Taking a recipe away takes it off the list.
delete from public.recipes where title = 't-dip';
insert into results select 'a deleted recipe leaves the list',
    (select count(*) from public.shopping_list_recipes where book = 'household:t-house') = 0;

select * from results;
rollback;
