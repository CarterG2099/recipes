-- Recipes schema. Run once in the Supabase SQL editor of the recipes project.
--
-- Access model: there is no app server. The browser talks to Supabase directly
-- with the anon key. Recipes are publicly readable (RLS select policy); writes
-- are allowed only for authenticated users whose email is in allowed_emails,
-- enforced by RLS write policies via is_editor(). The allowed_emails table is
-- itself unreadable from the client (RLS, no policies) and is consulted only
-- through the SECURITY DEFINER is_editor() function.

create table if not exists public.recipes (
    id                bigint generated always as identity primary key,
    title             text not null,
    description       text,
    ingredients       jsonb not null default '[]'::jsonb,   -- array of strings
    instructions      jsonb not null default '[]'::jsonb,   -- array of strings (steps)
    prep_time_minutes integer,
    cook_time_minutes integer,
    servings          text,
    tags              text[] not null default '{}',
    source_url        text,
    image_urls        text[] not null default '{}',         -- photos of the recipe/card (Supabase Storage)
    is_favorite       boolean not null default false,        -- shared "family favorites"
    notes             text,                                  -- family notes/tweaks
    created_by        text,
    created_at        timestamptz not null default now(),
    updated_at        timestamptz not null default now()
);

-- Migration for pre-existing databases: single image_url → image_urls array.
alter table public.recipes add column if not exists image_urls text[] not null default '{}';
do $$
begin
    if exists (select 1 from information_schema.columns
               where table_schema = 'public' and table_name = 'recipes' and column_name = 'image_url') then
        update public.recipes set image_urls = array[image_url]
            where image_url is not null and image_urls = '{}';
        alter table public.recipes drop column image_url;
    end if;
end $$;

create index if not exists recipes_updated_at_idx on public.recipes (updated_at desc);

-- Keep updated_at current on every update.
create or replace function public.set_updated_at()
returns trigger language plpgsql
set search_path = '' as $$
begin
    new.updated_at = now();
    return new;
end;
$$;

drop trigger if exists recipes_set_updated_at on public.recipes;
create trigger recipes_set_updated_at
    before update on public.recipes
    for each row execute function public.set_updated_at();

alter table public.recipes enable row level security;

-- Public read for anon + authenticated.
drop policy if exists recipes_public_read on public.recipes;
create policy recipes_public_read on public.recipes
    for select to anon, authenticated using (true);

-- Editor/admin allowlist. Admins (is_admin) can also manage this list from the
-- in-app Admin page; everyone in the table is an editor.
create table if not exists public.allowed_emails (
    email    text primary key,
    is_admin boolean not null default false
);
alter table public.allowed_emails enable row level security;

-- Editors with the same household label share their recipes: each can edit and
-- delete the others' (see can_edit()). Null means no household.
alter table public.allowed_emails add column if not exists household text;

-- Seed admins (also editors).
insert into public.allowed_emails (email, is_admin) values
    ('cgividen20@gmail.com', true),
    ('mgividen@gmail.com', true)
    on conflict (email) do update set is_admin = true;

-- is_editor() / is_admin(): true when the logged-in email is allowlisted (and, for
-- is_admin, flagged admin). SECURITY DEFINER so they read allowed_emails despite
-- RLS. The frontend calls them to decide what controls to show; the policies below
-- use them as the real boundary. Defined before the policies that reference them.
create or replace function public.is_editor()
returns boolean
language sql
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.allowed_emails
    where lower(email) = lower(coalesce(auth.email(), ''))
  );
$$;
revoke all on function public.is_editor() from public;
grant execute on function public.is_editor() to authenticated;

create or replace function public.is_admin()
returns boolean
language sql
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.allowed_emails
    where lower(email) = lower(coalesce(auth.email(), '')) and is_admin
  );
$$;
revoke all on function public.is_admin() from public;
grant execute on function public.is_admin() to authenticated;

-- my_household(): emails sharing the logged-in user's household, their own
-- included; empty when they have none. The frontend uses it to show Edit on a
-- household member's recipe (docs/js/access.js mirrors can_edit()).
create or replace function public.my_household()
returns setof text
language sql
security definer
set search_path = ''
as $$
  select lower(them.email)
  from public.allowed_emails me
  join public.allowed_emails them on them.household = me.household
  where lower(me.email) = lower(coalesce(auth.email(), ''));
$$;
revoke all on function public.my_household() from public, anon;
grant execute on function public.my_household() to authenticated;

-- can_edit(owner): whether the logged-in user may modify a recipe whose
-- created_by is `owner` — admins anything, others their own recipes and their
-- household's. Callers still require is_editor() separately.
create or replace function public.can_edit(owner text)
returns boolean
language sql
security definer
set search_path = ''
as $$
  select public.is_admin()
      or (coalesce(owner, '') <> '' and lower(owner) = lower(coalesce(auth.email(), '')))
      or lower(coalesce(owner, '')) in (select public.my_household());
$$;
revoke all on function public.can_edit(text) from public, anon;
grant execute on function public.can_edit(text) to authenticated;

-- Any editor can (un)favorite any recipe — favorites are a shared family list, so
-- this bypasses the owner-only update policy via SECURITY DEFINER.
create or replace function public.set_favorite(rid bigint, val boolean)
returns void language sql security definer set search_path = '' as $$
  update public.recipes set is_favorite = val
  where id = rid and public.is_editor();
$$;
revoke all on function public.set_favorite(bigint, boolean) from public;
grant execute on function public.set_favorite(bigint, boolean) to authenticated;

-- Admins manage the allowlist directly (RLS-gated). is_editor()/is_admin() are
-- SECURITY DEFINER so they bypass these policies and keep working.
drop policy if exists allowed_emails_admin_select on public.allowed_emails;
create policy allowed_emails_admin_select on public.allowed_emails
    for select to authenticated using (public.is_admin());
drop policy if exists allowed_emails_admin_insert on public.allowed_emails;
create policy allowed_emails_admin_insert on public.allowed_emails
    for insert to authenticated with check (public.is_admin());
drop policy if exists allowed_emails_admin_update on public.allowed_emails;
create policy allowed_emails_admin_update on public.allowed_emails
    for update to authenticated using (public.is_admin()) with check (public.is_admin());
drop policy if exists allowed_emails_admin_delete on public.allowed_emails;
create policy allowed_emails_admin_delete on public.allowed_emails
    for delete to authenticated using (public.is_admin());

-- What to call each editor ("Mom", "Carter"), set on the Admin page.
alter table public.allowed_emails add column if not exists display_name text;

-- editor_name(who): the name to show for the editor with email `who`, for the
-- recipe page's "Added by". Editors only: recipe pages are public, and the
-- allowlist (and so everyone's email) is not. Falls back to the email itself
-- when no name is set or `who` is no longer on the list.
create or replace function public.editor_name(who text)
returns text
language sql
security definer
set search_path = ''
as $$
  select case when public.is_editor() then coalesce(
    (select nullif(trim(display_name), '') from public.allowed_emails where lower(email) = lower(who)),
    who)
  end;
$$;
revoke all on function public.editor_name(text) from public, anon;
grant execute on function public.editor_name(text) to authenticated;

-- Write policies: admins may modify any recipe; non-admin editors only ones they
-- or their household created (can_edit()). Inserts must stamp created_by as the
-- creator themselves (admins exempt) so ownership can't be spoofed.
drop policy if exists recipes_editor_insert on public.recipes;
create policy recipes_editor_insert on public.recipes
    for insert to authenticated with check (
        public.is_admin()
        or (public.is_editor() and lower(coalesce(created_by, '')) = lower(coalesce(auth.email(), '')))
    );

drop policy if exists recipes_editor_update on public.recipes;
create policy recipes_editor_update on public.recipes
    for update to authenticated
    using (public.is_editor() and public.can_edit(created_by))
    with check (public.is_editor() and public.can_edit(created_by));

drop policy if exists recipes_editor_delete on public.recipes;
create policy recipes_editor_delete on public.recipes
    for delete to authenticated
    using (public.is_editor() and public.can_edit(created_by));

-- ── Image storage ──────────────────────────────────────────────────────────
-- Public bucket for recipe/card photos. Anyone can view; only allowlisted
-- editors can upload/replace/remove (same is_editor() gate as recipes).
insert into storage.buckets (id, name, public)
values ('recipe-images', 'recipe-images', true)
on conflict (id) do nothing;

-- No SELECT policy: a public bucket serves object URLs directly, and omitting
-- the policy prevents clients from listing every file in the bucket.

drop policy if exists "recipe images editor insert" on storage.objects;
create policy "recipe images editor insert" on storage.objects
  for insert to authenticated with check (bucket_id = 'recipe-images' and public.is_editor());

drop policy if exists "recipe images editor update" on storage.objects;
create policy "recipe images editor update" on storage.objects
  for update to authenticated using (bucket_id = 'recipe-images' and public.is_editor());

drop policy if exists "recipe images editor delete" on storage.objects;
create policy "recipe images editor delete" on storage.objects
  for delete to authenticated using (bucket_id = 'recipe-images' and public.is_editor());

-- ── Nutrition ──────────────────────────────────────────────────────────────
-- Per serving. Additive and nullable, so nothing changes for a recipe nobody
-- has estimated. No new policies: these are columns on recipes, and
-- recipes_editor_update already governs them.
--
-- servings_count is separate from `servings` because that one is free text
-- ("4", "18", but nothing stops "4-6 servings"); dividing needs a number.
-- nutrition_source records how the numbers got there — the Gemini estimator, a
-- person, or Plates adding the ingredients up with USDA's figures
-- ('ingredients', written by plates.set_recipe_nutrition, or by Calculate when
-- every line was found) or Calculate looking most lines up and the AI
-- estimating the rest ('lookup') — and editing an estimated or worked-out value
-- flips it to manual.
alter table public.recipes
  add column if not exists servings_count       numeric,
  add column if not exists calories             numeric,
  add column if not exists protein_g            numeric,
  add column if not exists carbs_g              numeric,
  add column if not exists fat_g                numeric,
  add column if not exists fiber_g              numeric,
  add column if not exists sodium_mg            numeric,
  add column if not exists nutrition_source     text
    check (nutrition_source is null or nutrition_source in ('gemini','manual')),
  add column if not exists nutrition_updated_at timestamptz;
alter table public.recipes drop constraint if exists recipes_nutrition_source_check;
alter table public.recipes add constraint recipes_nutrition_source_check
  check (nutrition_source is null or nutrition_source in ('gemini', 'manual', 'ingredients', 'lookup'));

-- ── Prices and receipts ────────────────────────────────────────────────────
-- Grocery prices for costing recipes, kept per "price book": a household
-- shares one ('household:<label>'), someone without a household has their own
-- (their email). Filled from receipts: read-receipt reads screenshots into a
-- receipts row of proposed changes, and the person approves them on the
-- Prices page. Receipt images are never stored.
create or replace function public.my_price_book()
returns text
language sql
security definer
set search_path = ''
as $$
  select case when me.household is not null then 'household:' || me.household else lower(me.email) end
  from public.allowed_emails me
  where lower(me.email) = lower(coalesce(auth.email(), ''));
$$;
revoke all on function public.my_price_book() from public, anon;
grant execute on function public.my_price_book() to authenticated;

create table if not exists public.prices (
    id         bigint generated always as identity primary key,
    book       text not null default public.my_price_book(),
    name       text not null check (btrim(name) <> ''),   -- "Great Value Black Beans"
    size       text,                                     -- "15 oz can", "per lb"
    price      numeric(10,2) not null check (price >= 0),
    store      text not null default 'Walmart',
    seen_on    date not null default current_date,       -- date of the receipt it came from
    created_by text default auth.email(),
    updated_at timestamptz not null default now()
);
create unique index if not exists prices_book_item_idx on public.prices (book, lower(name), lower(coalesce(size, '')));
drop trigger if exists prices_set_updated_at on public.prices;
create trigger prices_set_updated_at before update on public.prices
    for each row execute function public.set_updated_at();
alter table public.prices enable row level security;

create table if not exists public.receipts (
    id           bigint generated always as identity primary key,
    book         text not null default public.my_price_book(),
    store        text not null default 'Walmart',
    purchased_on date,
    -- [{ name, size, qty, price, match_id }] as read; approved on the Prices page
    items        jsonb not null default '[]'::jsonb,
    status       text not null default 'review' check (status in ('review', 'done', 'discarded')),
    created_by   text default auth.email(),
    created_at   timestamptz not null default now()
);
alter table public.receipts enable row level security;

-- Editors see and change only their own price book.
drop policy if exists prices_book on public.prices;
create policy prices_book on public.prices for all to authenticated
    using (public.is_editor() and book = public.my_price_book())
    with check (public.is_editor() and book = public.my_price_book());
drop policy if exists receipts_book on public.receipts;
create policy receipts_book on public.receipts for all to authenticated
    using (public.is_editor() and book = public.my_price_book())
    with check (public.is_editor() and book = public.my_price_book());

-- ── Bulk add review ────────────────────────────────────────────────────────
-- Bulk add saves each recipe as soon as it is read, before anyone has checked
-- it; needs_review marks those until an editor saves them from the edit form
-- or marks them reviewed. recipes_editor_update already governs it.
alter table public.recipes
  add column if not exists needs_review boolean not null default false;

-- ── Ingredient items ───────────────────────────────────────────────────────
-- Each line of `ingredients`, read into { qty, unit, size, name, staple } by
-- docs/js/ingredients.js when a recipe is saved, so Plates can build shopping
-- lists without asking an AI to split the text. One entry per line, same
-- order; null for a line that isn't an ingredient ("For the sauce:") or that
-- couldn't be read. Null for the whole column until a recipe is parsed. The
-- text array stays the source for display, scaling and search.
alter table public.recipes
  add column if not exists ingredient_items jsonb;

-- ── Recipe costs ───────────────────────────────────────────────────────────
-- What each ingredient line costs, from the recipe owner's price book, and the
-- batch total. Worked out here in the database so it stays right however a
-- price changes (Prices page, a receipt, Plates): a trigger on recipes fills
-- the costs when the ingredients or the hand-picked matches change, and one on
-- prices refreshes every recipe in that book when a price is added, changed
-- or removed.
--
-- ingredient_costs lines up with ingredient_items (and so with ingredients):
--   null                          — a line with no ingredient to price
--   {"staple": true}              — salt, spices…: not priced, not in the total
--   {"none": true}                — someone chose "no price" for it
--   {"price_id": n|null, "cost": x|null, "estimate": bool, "auto": bool}
--     price_id null: nothing on the price list matched;
--     cost null: matched, but the amounts couldn't be compared ("1 cup" of
--     something sold by the count); estimate: a conversion that is close but
--     not exact (cups to ounces by weight, an onion's typical weight).
-- price_picks: { "<ingredient name>": price id, or null for "no price" }, the
-- hand fixes; anything not in it is matched by name automatically.
alter table public.recipes
  add column if not exists price_picks      jsonb not null default '{}'::jsonb,
  add column if not exists ingredient_costs jsonb,
  add column if not exists cost_total       numeric(10,2);

-- The price book a recipe is costed from: its owner's, the same rule as
-- my_price_book() (a household shares one).
create or replace function public.price_book_of(owner text)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    (select case when household is not null then 'household:' || household else lower(email) end
       from public.allowed_emails where lower(email) = lower(owner)),
    lower(owner));
$$;
revoke all on function public.price_book_of(text) from public, anon;

-- An amount in a comparable base: grams, millilitres, a count, or (for units
-- that only compare with themselves, like "clove") the unit's own name.
create or replace function public.cost_measure(qty numeric, unit text, out amount numeric, out dim text)
language plpgsql
immutable
set search_path = ''
as $$
declare
  u text := lower(coalesce(btrim(unit), ''));
  q numeric := coalesce(qty, 1);
begin
  u := regexp_replace(u, '\.', '', 'g');
  case
    when u in ('g', 'gram', 'grams') then amount := q; dim := 'g';
    when u in ('kg') then amount := q * 1000; dim := 'g';
    when u in ('oz', 'ounce', 'ounces') then amount := q * 28.3495; dim := 'g';
    when u in ('lb', 'lbs', 'pound', 'pounds') then amount := q * 453.592; dim := 'g';
    when u in ('ml') then amount := q; dim := 'ml';
    when u in ('l', 'liter', 'liters', 'litre', 'litres') then amount := q * 1000; dim := 'ml';
    when u in ('tsp') then amount := q * 4.92892; dim := 'ml';
    when u in ('tbsp') then amount := q * 14.7868; dim := 'ml';
    when u in ('cup', 'cups') then amount := q * 236.588; dim := 'ml';
    when u in ('fl oz', 'floz') then amount := q * 29.5735; dim := 'ml';
    when u in ('pt', 'pint', 'pints') then amount := q * 473.176; dim := 'ml';
    when u in ('qt', 'quart', 'quarts') then amount := q * 946.353; dim := 'ml';
    when u in ('gal', 'gallon', 'gallons') then amount := q * 3785.41; dim := 'ml';
    when u in ('', 'each', 'ea', 'ct', 'count', 'pk', 'pack') then amount := q; dim := 'count';
    when u in ('dozen', 'doz') then amount := q * 12; dim := 'count';
    else amount := q; dim := u;
  end case;
end;
$$;

-- How much a price-list item holds, from its free-text size: "15 oz can",
-- "per lb", "3 lb bag", "1/2 gal", "12 ct", "dozen". No size means one item.
-- Null when the size can't be read.
create or replace function public.package_measure(size text, out amount numeric, out dim text)
language plpgsql
immutable
set search_path = ''
as $$
declare
  s text := lower(btrim(coalesce(size, '')));
  m text[];
  q numeric;
begin
  if s = '' or s in ('each', 'ea') then amount := 1; dim := 'count'; return; end if;
  s := regexp_replace(s, '^per\s+', '');
  m := regexp_match(s, '^(\d+\s*/\s*\d+|\d*\.?\d+)?\s*(fl\.?\s*oz|oz|ounces?|lbs?|pounds?|kg|g|grams?|ml|l|liters?|gal|gallons?|qt|quarts?|pt|pints?|ct|count|pk|pack|dozen|doz|each|ea)\M');
  if m is null then return; end if;
  if m[1] is null then q := 1;
  elsif m[1] like '%/%' then q := split_part(m[1], '/', 1)::numeric / nullif(split_part(m[1], '/', 2)::numeric, 0);
  else q := m[1]::numeric;
  end if;
  select c.amount, c.dim into amount, dim from public.cost_measure(q, regexp_replace(m[2], '\s+', ' ', 'g')) c;
end;
$$;

-- A counted vegetable or fruit's typical weight in grams ("1 onion" against a
-- 3 lb bag). Mirrors PRODUCE_GRAMS in docs/js/cooking.js; the longest name
-- that appears in the ingredient wins ("green onion" over "onion").
create or replace function public.produce_grams(name text)
returns numeric
language sql
immutable
set search_path = ''
as $$
  select (v.value)::numeric
  from jsonb_each_text('{"onion":110,"bell pepper":120,"poblano":113,"jalapeño":14,"jalapeno":14,"serrano":6,
    "banana pepper":30,"carrot":61,"celery":40,"zucchini":196,"squash":196,"potato":213,"sweet potato":130,
    "tomato":123,"tomatillo":34,"cucumber":300,"eggplant":450,"green onion":15,"avocado":200,"lemon":100,
    "lime":67,"apple":182,"banana":118,"orange":131,"peach":150,"pear":178,"mango":335,"egg":50}'::jsonb) v
  where lower(coalesce(name, '')) ~ ('\m' || v.key || '\M') or lower(coalesce(name, '')) ~ ('\m' || v.key || 'e?s\M')
  order by length(v.key) desc
  limit 1;
$$;

-- The cost of one ingredient (a stored ingredient_items entry) from a price
-- and its package size, and whether the conversion was an estimate.
create or replace function public.ingredient_cost(item jsonb, price numeric, size text, out cost numeric, out estimate boolean)
language plpgsql
immutable
set search_path = ''
as $$
declare
  qty numeric := coalesce((item->>'qty')::numeric, 1);
  unit text := lower(coalesce(item->>'unit', ''));
  pk record;
  it record;
  g numeric;
begin
  estimate := false;
  select * into pk from public.package_measure(size);
  if pk.dim is null or pk.amount is null or pk.amount = 0 then return; end if;

  if unit in ('can', 'jar', 'bottle', 'box', 'bag', 'package') then
    if pk.dim = 'count' then cost := price * qty / pk.amount; return; end if;
    if item->'size' is null or jsonb_typeof(item->'size') <> 'object' then return; end if;
    select * into it from public.cost_measure(qty * (item->'size'->>'qty')::numeric, item->'size'->>'unit');
  else
    select * into it from public.cost_measure(qty, unit);
  end if;

  if it.dim = pk.dim then
    cost := price * it.amount / pk.amount;
  elsif it.dim in ('g', 'ml') and pk.dim in ('g', 'ml') then
    cost := price * it.amount / pk.amount;          -- a millilitre taken as a gram
    estimate := true;
  elsif it.dim = 'count' and pk.dim = 'g' then
    g := public.produce_grams(item->>'name');
    if g is not null then cost := price * qty * g / pk.amount; estimate := true; end if;
  elsif it.dim = 'clove' and pk.dim = 'count' then
    cost := price * qty / 10 / pk.amount;            -- about 10 cloves to a head
    estimate := true;
  elsif it.dim = 'clove' and pk.dim = 'g' then
    cost := price * qty * 5 / pk.amount;             -- about 5 g a clove
    estimate := true;
  end if;
end;
$$;

-- The price-list item an ingredient matches by name: every word of the
-- ingredient's name (3+ letters) starts a word in the item's name; the
-- shortest such name wins, then the most recently seen.
create or replace function public.match_price(book text, ingredient text)
returns bigint
language sql
stable
security definer
set search_path = ''
as $$
  with words as (
    select regexp_replace(w, '([^a-z0-9])', '\\\1', 'g') as w
    from regexp_split_to_table(lower(coalesce(ingredient, '')), '[^a-zà-ÿ0-9]+') w
    where length(w) >= 3
  )
  select p.id
  from public.prices p
  where p.book = match_price.book
    and exists (select 1 from words)
    and not exists (select 1 from words where lower(p.name) !~ ('\m' || words.w))
  order by length(p.name), p.seen_on desc, p.id desc
  limit 1;
$$;
revoke all on function public.match_price(text, text) from public, anon;

-- Every line's cost and the total for a recipe's ingredient_items, costed
-- from `book`. Returns {"lines": [...], "total": n|null}; total is null when
-- nothing could be priced.
create or replace function public.recipe_costs(items jsonb, picks jsonb, book text)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  item jsonb;
  key text;
  pid bigint;
  auto boolean;
  p record;
  c record;
  lines jsonb := '[]'::jsonb;
  total numeric := 0;
  priced int := 0;
begin
  if items is null or jsonb_typeof(items) <> 'array' then return jsonb_build_object('lines', null, 'total', null); end if;
  for item in select value from jsonb_array_elements(items) loop
    if item is null or jsonb_typeof(item) <> 'object' or coalesce(item->>'name', '') = '' then
      lines := lines || 'null'::jsonb; continue;
    end if;
    if coalesce((item->>'staple')::boolean, false) then
      lines := lines || '{"staple": true}'::jsonb; continue;
    end if;
    key := lower(btrim(item->>'name'));
    pid := null; auto := true;
    if picks ? key then
      if jsonb_typeof(picks->key) = 'null' then lines := lines || '{"none": true}'::jsonb; continue; end if;
      select id into pid from public.prices where id = (picks->>key)::bigint and prices.book = recipe_costs.book;
      auto := pid is null;   -- a pick that's gone from the list falls back to matching
    end if;
    if pid is null then pid := public.match_price(book, item->>'name'); end if;
    if pid is null then
      lines := lines || jsonb_build_object('price_id', null, 'cost', null, 'estimate', false, 'auto', true); continue;
    end if;
    select price, size into p from public.prices where id = pid;
    select * into c from public.ingredient_cost(item, p.price, p.size);
    lines := lines || jsonb_build_object('price_id', pid, 'cost', round(c.cost, 2), 'estimate', c.estimate, 'auto', auto);
    if c.cost is not null then total := total + c.cost; priced := priced + 1; end if;
  end loop;
  return jsonb_build_object('lines', lines, 'total', case when priced > 0 then round(total, 2) end);
end;
$$;
revoke all on function public.recipe_costs(jsonb, jsonb, text) from public, anon;

create or replace function public.recipes_fill_costs()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  r jsonb := public.recipe_costs(new.ingredient_items, new.price_picks, public.price_book_of(new.created_by));
begin
  new.ingredient_costs := r->'lines';
  new.cost_total := (r->>'total')::numeric;
  return new;
end;
$$;
drop trigger if exists recipes_fill_costs on public.recipes;
create trigger recipes_fill_costs
    before insert or update of ingredient_items, price_picks, created_by on public.recipes
    for each row execute function public.recipes_fill_costs();

create or replace function public.prices_refresh_costs()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  b text;
begin
  for b in select distinct x from unnest(array[case when tg_op <> 'INSERT' then old.book end,
                                                case when tg_op <> 'DELETE' then new.book end]) x where x is not null loop
    update public.recipes r
       set ingredient_costs = k.c->'lines', cost_total = (k.c->>'total')::numeric
      from (select id, public.recipe_costs(ingredient_items, price_picks, b) as c
              from public.recipes where public.price_book_of(created_by) = b) k
     where r.id = k.id
       and (r.ingredient_costs is distinct from k.c->'lines' or r.cost_total is distinct from (k.c->>'total')::numeric);
  end loop;
  return null;
end;
$$;
drop trigger if exists prices_refresh_costs on public.prices;
create trigger prices_refresh_costs
    after insert or update or delete on public.prices
    for each row execute function public.prices_refresh_costs();

-- Fill in recipes saved before costing existed.
update public.recipes set price_picks = price_picks where ingredient_costs is null;
