import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseQty, fmtFrac, transform, convertTemps, parseTimers, segmentStep, fmtClock, filterRecipes,
  filterByOwner, collectTags, totalMinutes, proteinPct, parseSearch, withTag, tagFromInput, tagSuggestions, nextUnitSystem, fmtMinutes, splitAmount,
  swipeDirection,
} from '../docs/js/cooking.js';

test('parseQty: integers, decimals, fractions, unicode, mixed', () => {
  assert.equal(parseQty('1'), 1);
  assert.equal(parseQty('0'), 0);
  assert.equal(parseQty('2.5'), 2.5);
  assert.equal(parseQty('.5'), 0.5);
  assert.equal(parseQty('  3  '), 3);
  assert.equal(parseQty('1/2'), 0.5);
  assert.equal(parseQty('3/4'), 0.75);
  assert.equal(parseQty('1 1/2'), 1.5);
  assert.equal(parseQty('½'), 0.5);
  assert.equal(parseQty('1½'), 1.5);
  assert.equal(parseQty('1 ½'), 1.5);
  assert.ok(Math.abs(parseQty('⅔') - 2 / 3) < 1e-9);
});

test('parseQty: invalid / hostile inputs return null (never throw)', () => {
  assert.equal(parseQty(''), null);
  assert.equal(parseQty('   '), null);
  assert.equal(parseQty(null), null);
  assert.equal(parseQty(undefined), null);
  assert.equal(parseQty('abc'), null);
  assert.equal(parseQty('cup'), null);
  assert.equal(parseQty('1/0'), null);   // no divide-by-zero
  assert.equal(parseQty('1/2/3'), null);
  assert.equal(parseQty('½½'), null);
  assert.equal(parseQty(5), 5);          // number coerced
});

test('fmtFrac: common fractions and whole numbers', () => {
  assert.equal(fmtFrac(0.5), '½');
  assert.equal(fmtFrac(0.25), '¼');
  assert.equal(fmtFrac(0.75), '¾');
  assert.equal(fmtFrac(1), '1');
  assert.equal(fmtFrac(2), '2');
  assert.equal(fmtFrac(1.5), '1 ½');
  assert.equal(fmtFrac(12.5), '12 ½');
  assert.ok(['⅓'].includes(fmtFrac(1 / 3)));
  assert.ok(['⅔'].includes(fmtFrac(2 / 3)));
});

test('fmtFrac: degenerate inputs are safe', () => {
  assert.equal(fmtFrac(0), '0');
  assert.equal(fmtFrac(-3), '0');
  assert.equal(fmtFrac(NaN), '0');
  assert.equal(fmtFrac(Infinity), '0');
});

test('transform: US→metric volume', () => {
  assert.equal(transform('1 cup milk', 1, 'metric'), '235 ml milk');
  assert.equal(transform('1/4 cup maple syrup', 1, 'metric'), '60 ml maple syrup');
  assert.equal(transform('2 tbsp olive oil', 1, 'metric'), '30 ml olive oil');
  assert.equal(transform('1 tsp salt', 1, 'metric'), '5 ml salt');
});

test('transform: US→metric weight', () => {
  assert.equal(transform('8 oz cream cheese', 1, 'metric'), '225 g cream cheese');
  assert.equal(transform('1 lb ground beef', 1, 'metric'), '455 g ground beef');
});

test('transform: scaling, with and without conversion', () => {
  assert.equal(transform('1 cup flour', 0.5, 'us'), '½ cup flour');
  assert.equal(transform('1 cup flour', 2, 'us'), '2 cup flour');
  assert.equal(transform('1 cup flour', 1, 'us'), '1 cup flour');
  assert.equal(transform('1 cup flour', 0.5, 'metric'), '65 g flour');
});

test('transform: "1 ½ cups" with a space scales as one and a half', () => {
  assert.equal(transform('1 ½ cups milk', 2, 'us'), '3 cups milk');
  assert.equal(transform('1 ½ cups milk', 1, 'metric'), '355 ml milk');
});

test('transform: Ounces shows liquids in fl oz and weights in oz, like store labels', () => {
  assert.equal(transform('3 cups chicken broth', 1, 'oz'), '24 fl oz chicken broth');
  assert.equal(transform('3 cups chicken broth', 2, 'oz'), '48 fl oz chicken broth');
  assert.equal(transform('1/4 cup maple syrup', 1, 'oz'), '2 fl oz maple syrup');
  assert.equal(transform('1/2 lb shredded cheese', 1, 'oz'), '8 oz shredded cheese');
  assert.equal(transform('3 lb chicken breast', 1, 'oz'), '48 oz chicken breast');
  assert.equal(transform('500 ml stock', 1, 'oz'), '16 ⅞ fl oz stock');
  assert.equal(transform('450 g pasta', 1, 'oz'), '15 ⅞ oz pasta');
});

test('transform: Ounces shows a cup of something dry by its weight, as its bag is labeled', () => {
  assert.equal(transform('4 cups old-fashioned rolled oats (use certified gluten-free oats)', 1, 'oz'), '13 oz old-fashioned rolled oats (use certified gluten-free oats)');
  assert.equal(transform('4 cups rolled oats', 2, 'oz'), '25 oz rolled oats', 'scaled with the recipe');
  assert.equal(transform('2 cups flour', 1, 'oz'), '9 oz flour');
  assert.equal(transform('1 cup brown sugar', 1, 'oz'), '8 oz brown sugar', 'the longer name wins (white sugar is 7)');
  assert.equal(transform('1 cup peanut butter', 1, 'oz'), '9 oz peanut butter');
  assert.equal(transform('½ cup butter, melted', 1, 'oz'), '4 oz butter, melted');
  assert.equal(transform('1/4 cup honey', 1, 'oz'), '3 oz honey');
  assert.equal(transform('⅔ cup dried fruit, chopped if large', 1, 'oz'), '3 ¼ oz dried fruit, chopped if large');
  assert.equal(transform('½ cup chocolate chips or coconut flakes', 1, 'oz'), '3 oz chocolate chips or coconut flakes', 'the first one named');
  assert.equal(transform('1 ½ cup raw nuts and/or seeds (I used 1 cup pecans and ½ cup pepitas)', 1, 'oz'),
    '5 oz raw nuts and/or seeds (I used 3 ½ oz pecans and 2 ¼ oz pepitas)', 'each amount by what follows it');
  assert.equal(transform('1-2 cups shredded cheese', 1, 'oz'), '4–8 oz shredded cheese');
});

test('transform: Ounces keeps liquids in fl oz, even named after something dry', () => {
  assert.equal(transform('½ cup melted coconut oil or olive oil', 1, 'oz'), '4 fl oz melted coconut oil or olive oil');
  assert.equal(transform('½ cup maple syrup or honey', 1, 'oz'), '4 fl oz maple syrup or honey');
  assert.equal(transform('1 cup almond milk', 1, 'oz'), '8 fl oz almond milk');
  assert.equal(transform('1 cup rice vinegar', 1, 'oz'), '8 fl oz rice vinegar');
  assert.equal(transform('1 cup buttermilk', 1, 'oz'), '8 fl oz buttermilk');
  assert.equal(transform('1 cup heavy cream', 1, 'oz'), '8 fl oz heavy cream');
});

test("transform: Ounces keeps the cups of something it can't weigh, rather than call it fl oz", () => {
  assert.equal(transform('1 cup ketchup', 1, 'oz'), '1 cup ketchup');
  assert.equal(transform('2 cups ketchup', 2, 'oz'), '4 cups ketchup');
  assert.equal(transform('1 cup cream cheese', 1, 'oz'), '8 oz cream cheese');
});

test('transform: Metric shows a cup of something dry in grams, and keeps liquids in ml', () => {
  assert.equal(transform('4 cups rolled oats', 1, 'metric'), '360 g rolled oats');
  assert.equal(transform('1 cup flour', 1, 'metric'), '125 g flour');
  assert.equal(transform('12 cups flour', 1, 'metric'), '1.5 kg flour');
  assert.equal(transform('1/4 cup honey', 1, 'metric'), '85 g honey');
  assert.equal(transform('1-2 cups shredded cheese', 1, 'metric'), '115–225 g shredded cheese');
  assert.equal(transform('1 ½ cup raw nuts and/or seeds (I used 1 cup pecans and ½ cup pepitas)', 1, 'metric'),
    '150 g raw nuts and/or seeds (I used 100 g pecans and 65 g pepitas)');
  assert.equal(transform('½ cup maple syrup', 1, 'metric'), '120 ml maple syrup');
  assert.equal(transform('1 cup almond milk', 1, 'metric'), '235 ml almond milk');
  assert.equal(transform('1 cup ketchup', 1, 'metric'), '235 ml ketchup', "can't weigh it");
  assert.equal(transform('2 tbsp flour', 1, 'metric'), '30 ml flour', 'spoonfuls stay spoon-sized');
  assert.equal(transform('250 ml flour', 1, 'metric'), '250 ml flour', 'already metric');
});

test('transform: Ounces keeps spoonfuls, oz amounts and counts as written (just scaled)', () => {
  assert.equal(transform('2 tbsp olive oil', 1, 'oz'), '2 tbsp olive oil');
  assert.equal(transform('1 tsp cumin', 2, 'oz'), '2 tsp cumin');
  assert.equal(transform('8 oz cream cheese', 2, 'oz'), '16 oz cream cheese');
  assert.equal(transform('2 cans (15 oz) black beans', 1, 'oz'), '2 cans (15 oz) black beans');
  assert.equal(transform('3 eggs', 2, 'oz'), '6 eggs');
  assert.equal(transform('15 ml soy sauce', 1, 'oz'), '1 tbsp soy sauce');
  assert.equal(transform('1-2 cups water', 1, 'oz'), '8–16 fl oz water');
});

test('transform: counted produce gets its typical weight in Ounces and Metric, not in US', () => {
  const line = '4 poblano peppers (or green bell peppers), diced';
  assert.equal(transform(line, 1, 'us'), line);
  assert.equal(transform(line, 1, 'oz'), `${line} (~17 oz)`);
  assert.equal(transform(line, 1, 'metric'), `${line} (~480 g)`);
  assert.equal(transform('2 onion, diced', 1, 'oz'), '2 onion, diced (~11 oz)');
  assert.equal(transform('1 lime, juiced', 1, 'oz'), '1 lime, juiced (~2 ½ oz)');
  assert.equal(transform('1 large sweet potato', 1, 'metric'), '1 large sweet potato (~170 g)');
  assert.equal(transform('2 zucchini', 2, 'oz'), '4 zucchini (~28 oz)');
  assert.equal(transform('2-3 carrots', 1, 'oz'), '2–3 carrots (~5 oz)');
  assert.equal(transform('8 potatoes', 1, 'metric'), '8 potatoes (~1.68 kg)');
});

test('transform: no produce weight for amounts given, containers, cloves, or non-produce', () => {
  assert.equal(transform('8 oz mushrooms', 1, 'oz'), '8 oz mushrooms');
  assert.equal(transform('2 cans (15 oz) black beans', 1, 'oz'), '2 cans (15 oz) black beans');
  assert.equal(transform('4 cloves garlic, minced', 1, 'oz'), '4 cloves garlic, minced');
  assert.equal(transform('1 head broccoli', 1, 'oz'), '1 head broccoli');
  assert.equal(transform('3 eggs', 1, 'oz'), '3 eggs');
  assert.equal(transform('1 onion and 1 carrot', 1, 'oz'), '1 onion and 1 carrot');
});

test('transform: measured produce gets about how many whole ones in Ounces and Metric, not in US', () => {
  const onion = '½ cup yellow onion, finely chopped';
  assert.equal(transform(onion, 1, 'us'), onion);
  assert.equal(transform(onion, 1, 'oz'), '2 ¾ oz yellow onion, finely chopped (~½ medium onion)');
  assert.equal(transform(onion, 1, 'metric'), '80 g yellow onion, finely chopped (~½ medium onion)');
  assert.equal(transform(onion, 3, 'metric'), '240 g yellow onion, finely chopped (~1 ½ medium onions)', 'scaled with the recipe');
  assert.equal(transform('1 cup diced green bell pepper', 1, 'oz'), '5 oz diced green bell pepper (~1 medium bell pepper)');
  assert.equal(transform('2 cups shredded carrots', 1, 'oz'), '9 oz shredded carrots (~4 ¼ medium carrots)');
  assert.equal(transform('2 cups diced tomato', 1, 'oz'), '13 oz diced tomato (~3 medium tomatoes)');
  assert.equal(transform('1 lb yellow onions', 1, 'oz'), '16 oz yellow onions (~3 medium onions)', 'a weight too');
  assert.equal(transform('1 lb yellow onions', 3, 'metric'), '1.36 kg yellow onions (~9 medium or 7 large onions)', 'large too when it comes out about whole');
  assert.equal(transform('3 cups chopped onion', 1, 'oz'), '17 oz chopped onion (~3 ¼ medium or 2 ½ large onions)');
  assert.equal(transform('1 cup chopped celery', 1, 'oz'), '3 ½ oz chopped celery (~2 ½ celery ribs)', 'celery in ribs');
  assert.equal(transform('½ cup sliced green onions', 1, 'oz'), '1 ¾ oz sliced green onions (~3 ¼ green onions)');
});

test('transform: no whole count for juice, zest, powders, cans, a spoonful, or produce it can\'t count', () => {
  assert.equal(transform('2 tbsp fresh lemon juice, divided', 1, 'metric'), '30 ml fresh lemon juice, divided');
  assert.equal(transform('1 tsp lemon zest', 1, 'metric'), '5 ml lemon zest');
  assert.equal(transform('1 tsp onion powder', 1, 'metric'), '5 ml onion powder');
  assert.equal(transform('1 cup frozen diced onion', 1, 'oz'), '1 cup frozen diced onion');
  assert.equal(transform('2 cups canned diced tomatoes', 1, 'oz'), '2 cups canned diced tomatoes');
  assert.equal(transform('1 tbsp minced onion', 1, 'metric'), '15 ml minced onion', 'under a quarter of one');
  assert.equal(transform('1 cup diced onion and celery', 1, 'oz'), '1 cup diced onion and celery', 'two kinds');
  assert.equal(transform('8 oz mushrooms', 1, 'metric'), '225 g mushrooms');
});

test('transform: a can with no size gets the standard size in Ounces and Metric', () => {
  assert.equal(transform('1 can black beans', 1, 'us'), '1 can black beans');
  assert.equal(transform('1 can black beans', 1, 'oz'), '1 can black beans (15 oz can)');
  assert.equal(transform('1 can black beans', 2, 'oz'), '2 can black beans (15 oz each)');
  assert.equal(transform('2 cans diced tomatoes', 1, 'oz'), '2 cans diced tomatoes (14.5 oz each)');
  assert.equal(transform('1 can tomato paste', 1, 'oz'), '1 can tomato paste (6 oz can)');
  assert.equal(transform('1 can crushed tomatoes', 1, 'oz'), '1 can crushed tomatoes (28 oz can)');
  assert.equal(transform('2 cans diced green chiles', 1, 'oz'), '2 cans diced green chiles (4 oz each)');
  assert.equal(transform('1 can coconut milk', 1, 'oz'), '1 can coconut milk (13.5 fl oz can)');
  assert.equal(transform('1 can coconut milk', 1, 'metric'), '1 can coconut milk (400 ml can)');
  assert.equal(transform('1 can black beans', 1, 'metric'), '1 can black beans (425 g can)');
});

test('transform: cans that already give a size, or unknown cans, are left alone', () => {
  assert.equal(transform('2 cans (15 oz) black beans', 1, 'oz'), '2 cans (15 oz) black beans');
  assert.equal(transform('1 (14.5 oz) can diced tomatoes', 1, 'oz'), '1 (14 ½ oz) can diced tomatoes');
  assert.equal(transform('1 can mystery filling', 1, 'oz'), '1 can mystery filling');
  assert.equal(transform('Add the beans to the can opener', 1, 'oz'), 'Add the beans to the can opener');
});

test('nextUnitSystem: counted produce gets a ⇄ too', () => {
  assert.equal(nextUnitSystem('4 poblano peppers', 1, 'us'), 'oz');
  assert.equal(nextUnitSystem('4 poblano peppers', 1, 'oz'), 'metric');
});

test('nextUnitSystem: cycles US → Ounces → Metric, skipping a choice that reads the same', () => {
  assert.equal(nextUnitSystem('3 cups chicken broth', 1, 'us'), 'oz');
  assert.equal(nextUnitSystem('3 cups chicken broth', 1, 'oz'), 'metric');
  assert.equal(nextUnitSystem('3 cups chicken broth', 1, 'metric'), 'us');
  // A spoonful reads the same in US and Ounces, so ⇄ goes straight to metric and back.
  assert.equal(nextUnitSystem('2 tbsp olive oil', 1, 'us'), 'metric');
  assert.equal(nextUnitSystem('2 tbsp olive oil', 1, 'metric'), 'us');
  // Nothing to convert: stays put.
  assert.equal(nextUnitSystem('3 eggs', 1, 'us'), 'us');
});

test('transform: ranges scale both ends', () => {
  assert.equal(transform('2-3 cloves garlic', 2, 'us'), '4–6 cloves garlic');
});

test('transform: non-quantified / unknown units pass through (scaled count only)', () => {
  assert.equal(transform('Salt to taste', 2, 'metric'), 'Salt to taste');
  assert.equal(transform('2 eggs', 2, 'metric'), '4 eggs');
  assert.equal(transform('flour', 2, 'metric'), 'flour');
  assert.equal(transform('a pinch of nutmeg', 2, 'metric'), 'a pinch of nutmeg');
});

test('transform: preserves leading indentation; safe on empty/null', () => {
  assert.equal(transform('  1 cup flour', 1, 'us'), '  1 cup flour');
  assert.equal(transform('', 2, 'us'), '');
  assert.equal(transform(null, 2, 'us'), '');
});

test('transform: metric→US returns a US unit (approx ok)', () => {
  const out = transform('250 ml milk', 1, 'us');
  assert.match(out, /cup/);
  const w = transform('200 g flour', 1, 'us');
  assert.match(w, /oz/);
});

test('transform: scales EVERY quantity incl. parentheticals (the 450g bug)', () => {
  // dual-unit line: scale both, don't convert (recipe already gives both systems)
  assert.equal(transform('1 lb (450 g) spaghetti', 1.5, 'us'), '1 ½ lb (675 g) spaghetti');
  assert.equal(transform('1 lb (450 g) spaghetti', 1.5, 'metric'), '1 ½ lb (675 g) spaghetti');
  assert.equal(transform('1 lb (450 g) spaghetti', 1, 'us'), '1 lb (450 g) spaghetti');
  assert.equal(transform('1 lb (450g) spaghetti', 2, 'us'), '2 lb (900 g) spaghetti');
});

test('transform: metric weights scale and convert', () => {
  assert.equal(transform('450 g flour', 2, 'metric'), '900 g flour');
  assert.equal(transform('1 kg potatoes', 0.5, 'metric'), '0.5 kg potatoes (~2 ½ medium potatoes)');
  assert.match(transform('450 g flour', 1, 'us'), /oz|lb/);
});

test('transform: leading count + parenthetical unit (cans)', () => {
  assert.equal(transform('1 (15 oz) can tomatoes', 2, 'us'), '2 (30 oz) can tomatoes');
  assert.equal(transform('1 (15 oz) can tomatoes', 1, 'metric'), '1 (425 g) can tomatoes');
});

test('convertTemps: F→C only in metric', () => {
  assert.equal(convertTemps('Bake at 350°F', 'metric'), 'Bake at 175°C');
  assert.equal(convertTemps('Bake at 350 degrees', 'metric'), 'Bake at 175°C');
  assert.equal(convertTemps('Bake at 450 F', 'metric'), 'Bake at 230°C');
  assert.equal(convertTemps('Bake at 350°F', 'us'), 'Bake at 350°F');
  assert.equal(convertTemps('no temperature here', 'metric'), 'no temperature here');
  assert.equal(convertTemps(null, 'metric'), '');
});

test('convertTemps: multiple temps in one line', () => {
  assert.equal(convertTemps('Sear at 400°F then finish at 350°F', 'metric'), 'Sear at 205°C then finish at 175°C');
});

test('parseTimers: detects durations and units', () => {
  assert.deepEqual(parseTimers('Bake 20 minutes'), [{ text: 'Bake ' }, { timer: 1200, label: '20 minutes' }]);
  assert.deepEqual(parseTimers('rest 1 hour').at(-1), { timer: 3600, label: '1 hour' });
  assert.deepEqual(parseTimers('chill 90 seconds').at(-1), { timer: 90, label: '90 seconds' });
  assert.deepEqual(parseTimers('cook 1.5 hours').at(-1), { timer: 5400, label: '1.5 hours' });
});

test('parseTimers: ranges, multiples, and no-timer steps', () => {
  const r = parseTimers('simmer 5-10 minutes');
  assert.equal(r.at(-1).timer, 300);
  const two = parseTimers('boil 10 min, then simmer 20 min').filter((s) => s.timer);
  assert.equal(two.length, 2);
  assert.deepEqual(parseTimers('Mix well until combined'), [{ text: 'Mix well until combined' }]);
});

test('parseTimers: does NOT match unit letters inside words (no false timers)', () => {
  assert.deepEqual(parseTimers('add 5 minced garlic cloves'), [{ text: 'add 5 minced garlic cloves' }]);
  assert.deepEqual(parseTimers('use 2 small onions'), [{ text: 'use 2 small onions' }]);
  assert.deepEqual(parseTimers(''), [{ text: '' }]);
});

test('segmentStep: detects both temps (highlight) and timers (tappable)', () => {
  const segs = segmentStep('Bake at 350°F for 20 minutes, then rest.');
  assert.ok(segs.some((s) => s.temp === '350°F'), 'has temp chip');
  assert.ok(segs.some((s) => s.timer === 1200 && s.label === '20 minutes'), 'has timer chip');
  // reassembling text/temp/timer labels reproduces the readable step
  const joined = segs.map((s) => s.text ?? s.temp ?? s.label).join('');
  assert.match(joined, /Bake at 350°F for 20 minutes, then rest\./);
});

test('segmentStep: plain step is a single text segment; °C detected too', () => {
  assert.deepEqual(segmentStep('Stir until combined'), [{ text: 'Stir until combined' }]);
  assert.ok(segmentStep('Heat oven to 175°C').some((s) => s.temp === '175°C'));
  assert.ok(segmentStep('bake at 350 degrees').some((s) => /350 degrees/.test(s.temp || '')));
});

test('fmtClock: mm:ss formatting and bounds', () => {
  assert.equal(fmtClock(1200), '20:00');
  assert.equal(fmtClock(65), '1:05');
  assert.equal(fmtClock(5), '0:05');
  assert.equal(fmtClock(0), '0:00');
  assert.equal(fmtClock(-10), '0:00');
  assert.equal(fmtClock(null), '0:00');
});

const SAMPLE = [
  { title: 'Apple Pie', tags: ['dessert', 'baking'], ingredients: ['2 apples'], is_favorite: true },
  { title: 'Beef Stew', tags: ['dinner', 'comfort'], ingredients: ['1 lb beef'], is_favorite: false },
  { title: 'Carrot Cake', tags: ['dessert'], ingredients: ['carrots', 'flour'], is_favorite: false },
];

test('filterRecipes: favorites only', () => {
  const r = filterRecipes(SAMPLE, { favoritesOnly: true });
  assert.deepEqual(r.map((x) => x.title), ['Apple Pie']);
});

test('filterRecipes: needs review only, combined with other filters', () => {
  const list = SAMPLE.map((r, i) => ({ ...r, needs_review: i !== 1 }));
  assert.deepEqual(filterRecipes(list, { reviewOnly: true }).map((x) => x.title), ['Apple Pie', 'Carrot Cake']);
  assert.deepEqual(filterRecipes(list, { reviewOnly: true, favoritesOnly: true }).map((x) => x.title), ['Apple Pie']);
  assert.equal(filterRecipes(list, {}).length, 3);
});

// prep, cook, and protein/carbs/fat grams at 400 kcal a serving.
const TIMED = [
  { title: 'Quick Salad', prep_time_minutes: 10, cook_time_minutes: 0, calories: 400, protein_g: 20, carbs_g: 40, fat_g: 18 },   // 10 total, 20%
  { title: 'Weeknight Stir Fry', prep_time_minutes: 20, cook_time_minutes: 25, calories: 400, protein_g: 45, carbs_g: 30, fat_g: 11 }, // 45 total, 45%
  { title: 'Crockpot Chili', prep_time_minutes: 20, cook_time_minutes: 390, calories: 400, protein_g: 55, carbs_g: 25, fat_g: 7 },  // 410 total, 55%
  { title: 'Roast', prep_time_minutes: 40, cook_time_minutes: 70, calories: 400, protein_g: 26, carbs_g: 10, fat_g: 28 },        // 110 total, 26%
  { title: 'Untimed Dip', prep_time_minutes: null, cook_time_minutes: null },
];
const titlesOf = (list) => list.map((r) => r.title);

test('totalMinutes and proteinPct', () => {
  assert.equal(totalMinutes(TIMED[2]), 410);
  assert.equal(totalMinutes({ prep_time_minutes: null, cook_time_minutes: 30 }), 30);
  assert.equal(totalMinutes(TIMED[4]), null);
  assert.equal(proteinPct(TIMED[1]), 45);
  assert.equal(proteinPct(TIMED[4]), null);
});

test('filterRecipes: total time buckets, each including its limit; untimed recipes only under Any', () => {
  assert.deepEqual(titlesOf(filterRecipes(TIMED, { totalTime: 'u30' })), ['Quick Salad']);
  assert.deepEqual(titlesOf(filterRecipes(TIMED, { totalTime: 'u60' })), ['Quick Salad', 'Weeknight Stir Fry']);
  assert.deepEqual(titlesOf(filterRecipes(TIMED, { totalTime: 'u120' })), ['Quick Salad', 'Weeknight Stir Fry', 'Roast']);
  assert.deepEqual(titlesOf(filterRecipes(TIMED, { totalTime: 'slow' })), ['Crockpot Chili']);
  assert.equal(filterRecipes(TIMED, { totalTime: '' }).length, 5);
  assert.deepEqual(titlesOf(filterRecipes([{ title: 'Exactly', prep_time_minutes: 30 }], { totalTime: 'u30' })), ['Exactly']);
});

test('filterRecipes: prep time is hands-on only, so a 20-minute-prep crockpot meal is quick', () => {
  assert.deepEqual(titlesOf(filterRecipes(TIMED, { prepTime: 'u15' })), ['Quick Salad']);
  assert.deepEqual(titlesOf(filterRecipes(TIMED, { prepTime: 'u30' })), ['Quick Salad', 'Weeknight Stir Fry', 'Crockpot Chili']);
  assert.deepEqual(titlesOf(filterRecipes(TIMED, { prepTime: 'u30', totalTime: 'slow' })), ['Crockpot Chili']);
});

test('filterRecipes: minimum protein share; recipes without nutrition are hidden while one is set', () => {
  assert.deepEqual(titlesOf(filterRecipes(TIMED, { minProtein: 40 })), ['Weeknight Stir Fry', 'Crockpot Chili']);
  assert.deepEqual(titlesOf(filterRecipes(TIMED, { minProtein: 50 })), ['Crockpot Chili']);
  assert.deepEqual(titlesOf(filterRecipes(TIMED, { minProtein: 25 })), ['Weeknight Stir Fry', 'Crockpot Chili', 'Roast']);
  assert.equal(filterRecipes(TIMED, { minProtein: 0 }).length, 5);
});

test('filterRecipes: sort by protein share, highest first, recipes without nutrition last', () => {
  assert.deepEqual(titlesOf(filterRecipes(TIMED, { sort: 'protein' })),
    ['Crockpot Chili', 'Weeknight Stir Fry', 'Roast', 'Quick Salad', 'Untimed Dip']);
});

test('filterRecipes: calories per serving buckets; recipes without nutrition hidden while one is set', () => {
  const list = [
    { title: 'Light', calories: 350, protein_g: 30, carbs_g: 30, fat_g: 10 },
    { title: 'Edge 400', calories: 400, protein_g: 40, carbs_g: 40, fat_g: 8 },
    { title: 'Edge 500', calories: 500, protein_g: 40, carbs_g: 50, fat_g: 15 },
    { title: 'Big', calories: 650, protein_g: 40, carbs_g: 70, fat_g: 20 },
    { title: 'Unknown' },
  ];
  assert.deepEqual(titlesOf(filterRecipes(list, { calories: 'u400' })), ['Light']);
  assert.deepEqual(titlesOf(filterRecipes(list, { calories: '400-500' })), ['Edge 400', 'Edge 500']);
  assert.deepEqual(titlesOf(filterRecipes(list, { calories: 'o500' })), ['Big']);
  assert.equal(filterRecipes(list, { calories: '' }).length, 5);
});

test('filterRecipes: minimum number of different plants', () => {
  const list = [
    { title: 'Few', ingredients: ['1 onion', '2 carrots'] },
    { title: 'Many', ingredients: ['1 onion', '2 carrots', '1 bell pepper', '1 zucchini', '1 can black beans', '1 lime'] },
    { title: 'None', ingredients: ['2 lb chicken'] },
  ];
  assert.deepEqual(titlesOf(filterRecipes(list, { minPlants: 5 })), ['Many']);
  assert.deepEqual(titlesOf(filterRecipes(list, { minPlants: 0 })), ['Few', 'Many', 'None']);
});

test('withTag: adds at the end without repeats, removes every copy, leaves the original alone', () => {
  const tags = ['dinner', 'chili'];
  assert.deepEqual(withTag(tags, 'potential', true), ['dinner', 'chili', 'potential']);
  assert.deepEqual(withTag(tags, 'chili', true), ['dinner', 'chili']);
  assert.deepEqual(withTag(['chili', 'dinner', 'chili'], 'chili', false), ['dinner']);
  assert.deepEqual(withTag(null, 'x', true), ['x']);
  assert.deepEqual(tags, ['dinner', 'chili']);
});

test('tagSuggestions: tags the recipe lacks, matching the text, starts-with first', () => {
  const all = ['chili', 'crockpot', 'high protein', 'mexican', 'potential', 'Dinner'];
  assert.deepEqual(tagSuggestions(all, ['chili'], ''), { options: ['crockpot', 'Dinner', 'high protein', 'mexican', 'potential'], create: '' });
  assert.deepEqual(tagSuggestions(all, ['chili'], 'p').options, ['potential', 'crockpot', 'high protein']);
  // A partial match still offers to create exactly what was typed.
  assert.deepEqual(tagSuggestions(all, [], 'DIN'), { options: ['Dinner'], create: 'DIN' });
});

test('tagSuggestions: offers to create only text that is not already a tag', () => {
  const all = ['chili', 'potential'];
  assert.deepEqual(tagSuggestions(all, [], '  weeknight   meals '), { options: [], create: 'weeknight meals' });
  assert.equal(tagSuggestions(all, [], 'Chili').create, '');
  assert.equal(tagSuggestions(all, ['potential'], 'potential').create, '');
  assert.deepEqual(tagSuggestions(all, ['potential'], 'potential').options, []);
});

test('tagFromInput: trims, squeezes spaces, and reuses an existing tag\'s spelling', () => {
  assert.equal(tagFromInput('  meal   prep ', []), 'meal prep');
  assert.equal(tagFromInput('Chili', ['chili', 'Dinner']), 'chili');
  assert.equal(tagFromInput('dinner', ['chili', 'Dinner']), 'Dinner');
  assert.equal(tagFromInput('   ', ['chili']), '');
  assert.equal(tagFromInput(null), '');
});

test('parseSearch: words, quoted phrases, and "-" to leave out', () => {
  assert.deepEqual(parseSearch('chicken -mushroom'), { include: ['chicken'], exclude: ['mushroom'] });
  assert.deepEqual(parseSearch('Chili -"Cottage Cheese" "white bean"'), { include: ['chili', 'white bean'], exclude: ['cottage cheese'] });
  assert.deepEqual(parseSearch('  -  '), { include: [], exclude: [] });
  assert.deepEqual(parseSearch(''), { include: [], exclude: [] });
});

test('filterRecipes: "-word" leaves out recipes whose ingredients have it, not ones that only mention it elsewhere', () => {
  const list = [
    { title: 'Mushroom Risotto', ingredients: ['8 oz mushrooms', '1 cup rice'] },
    { title: 'Chicken Chili', description: 'No mushrooms here!', ingredients: ['2 lb chicken', '1 cup cottage cheese'] },
    { title: 'Salad', ingredients: ['lettuce'] },
  ];
  assert.deepEqual(titlesOf(filterRecipes(list, { search: '-mushroom' })), ['Chicken Chili', 'Salad']);
  assert.deepEqual(titlesOf(filterRecipes(list, { search: '-"cottage cheese"' })), ['Mushroom Risotto', 'Salad']);
  assert.deepEqual(titlesOf(filterRecipes(list, { search: 'chili -"cottage cheese"' })), []);
});

test('filterRecipes: potential recipes are hidden until the potential tag is picked', () => {
  const list = [
    { title: 'Keeper', tags: ['dinner'] },
    { title: 'Trying', tags: ['potential', 'chili'] },
    { title: 'Also trying', tags: ['Potential'] },
  ];
  assert.deepEqual(titlesOf(filterRecipes(list, { hidePotential: true })), ['Keeper']);
  assert.deepEqual(titlesOf(filterRecipes(list, { hidePotential: true, activeTags: ['potential'] })), ['Trying']);
  assert.deepEqual(titlesOf(filterRecipes(list, { hidePotential: true, activeTags: ['Potential'] })), ['Also trying']);
  assert.equal(filterRecipes(list, {}).length, 3);   // off unless asked for
  // A search finds them too; leaving words out alone doesn't.
  assert.deepEqual(titlesOf(filterRecipes(list, { hidePotential: true, search: 'trying' })), ['Trying', 'Also trying']);
  assert.deepEqual(titlesOf(filterRecipes(list, { hidePotential: true, search: '-mushroom' })), ['Keeper']);
});

test('filterRecipes: multi-tag is AND (must match all)', () => {
  assert.deepEqual(filterRecipes(SAMPLE, { activeTags: ['dessert'] }).map((x) => x.title), ['Apple Pie', 'Carrot Cake']);
  assert.deepEqual(filterRecipes(SAMPLE, { activeTags: ['dessert', 'baking'] }).map((x) => x.title), ['Apple Pie']);
  assert.deepEqual(filterRecipes(SAMPLE, { activeTags: ['dinner', 'dessert'] }), []);
});

test('filterRecipes: search across title, ingredients, tags (case-insensitive)', () => {
  assert.deepEqual(filterRecipes(SAMPLE, { search: 'beef' }).map((x) => x.title), ['Beef Stew']);
  assert.deepEqual(filterRecipes(SAMPLE, { search: 'COMFORT' }).map((x) => x.title), ['Beef Stew']);
  assert.deepEqual(filterRecipes(SAMPLE, { search: 'flour' }).map((x) => x.title), ['Carrot Cake']);
  assert.equal(filterRecipes(SAMPLE, { search: 'zzz' }).length, 0);
});

test('filterRecipes: multi-term search is AND, order-independent, across fields', () => {
  // both terms in the same recipe (ingredient + ingredient)
  assert.deepEqual(filterRecipes(SAMPLE, { search: 'carrot flour' }).map((x) => x.title), ['Carrot Cake']);
  assert.deepEqual(filterRecipes(SAMPLE, { search: 'flour carrot' }).map((x) => x.title), ['Carrot Cake']);
  // term in title + term in tag
  assert.deepEqual(filterRecipes(SAMPLE, { search: 'apple dessert' }).map((x) => x.title), ['Apple Pie']);
  // terms spanning different recipes → no single recipe matches both
  assert.equal(filterRecipes(SAMPLE, { search: 'beef dessert' }).length, 0);
  // extra/leading/trailing whitespace is ignored
  assert.deepEqual(filterRecipes(SAMPLE, { search: '  beef   comfort  ' }).map((x) => x.title), ['Beef Stew']);
});

test('filterRecipes: sorting', () => {
  assert.deepEqual(filterRecipes(SAMPLE, { sort: 'az' }).map((x) => x.title), ['Apple Pie', 'Beef Stew', 'Carrot Cake']);
  assert.deepEqual(filterRecipes(SAMPLE, { sort: 'newest' }).map((x) => x.title), ['Carrot Cake', 'Beef Stew', 'Apple Pie']);
  assert.deepEqual(filterRecipes(SAMPLE, { sort: 'oldest' }).map((x) => x.title), ['Apple Pie', 'Beef Stew', 'Carrot Cake']);
});

test('filterRecipes: handles empty input and missing fields', () => {
  assert.deepEqual(filterRecipes([], {}), []);
  assert.deepEqual(filterRecipes(undefined, {}), []);
  const sparse = [{ title: 'Plain' }];
  assert.deepEqual(filterRecipes(sparse, { search: 'plain' }).length, 1);
  assert.deepEqual(filterRecipes(sparse, { activeTags: ['x'] }).length, 0);
});

const OWNED = [
  { title: 'Mine Lower', created_by: 'me@example.com', tags: ['dinner'], ingredients: [] },
  { title: 'Mine Mixed Case', created_by: 'Me@Example.COM', tags: ['baking'], ingredients: [] },
  { title: 'Partner', created_by: 'partner@example.com', tags: ['soup', 'dinner'], ingredients: [] },
  { title: 'Theirs', created_by: 'them@example.com', tags: ['mom'], ingredients: [] },
  { title: 'Nobody', created_by: null, tags: ['old', ''], ingredients: [] },
];
const titles = (list) => list.map((x) => x.title);

test('filterRecipes: owner mine matches created_by case-insensitively', () => {
  assert.deepEqual(titles(filterRecipes(OWNED, { owner: 'mine', mine: ['ME@example.com'] })), ['Mine Lower', 'Mine Mixed Case']);
});

test('filterRecipes: owner mine includes household members', () => {
  assert.deepEqual(titles(filterRecipes(OWNED, { owner: 'mine', mine: ['me@example.com', 'Partner@example.com'] })),
    ['Mine Lower', 'Mine Mixed Case', 'Partner']);
});

test('filterRecipes: owner others excludes the household and includes unowned recipes', () => {
  assert.deepEqual(titles(filterRecipes(OWNED, { owner: 'others', mine: ['me@example.com', 'partner@example.com'] })), ['Theirs', 'Nobody']);
});

test('filterRecipes: owner all (the default) ignores created_by', () => {
  assert.equal(filterRecipes(OWNED, { owner: 'all', mine: ['me@example.com'] }).length, 5);
  assert.equal(filterRecipes(OWNED).length, 5);
});

test('filterByOwner: empty or blank emails never match unowned recipes', () => {
  assert.deepEqual(filterByOwner(OWNED, 'mine', []), []);
  assert.deepEqual(filterByOwner(OWNED, 'mine', ['', null]), []);
  assert.equal(filterByOwner(OWNED, 'others', ['']).length, 5);
  assert.deepEqual(filterByOwner(null, 'mine', ['me@example.com']), []);
});

test('filterRecipes: owner combines with search and favorites', () => {
  const list = [
    { title: 'My Pie', created_by: 'me@example.com', tags: [], ingredients: [], is_favorite: true },
    { title: 'My Stew', created_by: 'me@example.com', tags: [], ingredients: [], is_favorite: false },
    { title: 'Their Pie', created_by: 'them@example.com', tags: [], ingredients: [], is_favorite: true },
  ];
  assert.deepEqual(titles(filterRecipes(list, { owner: 'mine', mine: ['me@example.com'], search: 'pie' })), ['My Pie']);
  assert.deepEqual(titles(filterRecipes(list, { owner: 'others', mine: ['me@example.com'], favoritesOnly: true })), ['Their Pie']);
});

test('collectTags: distinct, sorted, blanks dropped', () => {
  assert.deepEqual(collectTags(OWNED), ['baking', 'dinner', 'mom', 'old', 'soup']);
  assert.deepEqual(collectTags([]), []);
  assert.deepEqual(collectTags(null), []);
});

test('collectTags over an owner view only shows that view\'s tags', () => {
  const mine = ['me@example.com', 'partner@example.com'];
  assert.deepEqual(collectTags(filterByOwner(OWNED, 'mine', mine)), ['baking', 'dinner', 'soup']);
  assert.deepEqual(collectTags(filterByOwner(OWNED, 'others', mine)), ['mom', 'old']);
});

test('fmtMinutes: minutes under an hour, then hours, with half hours as ½', () => {
  assert.equal(fmtMinutes(20), '20 min');
  assert.equal(fmtMinutes(60), '1 hr');
  assert.equal(fmtMinutes(90), '1½ hr');
  assert.equal(fmtMinutes(390), '6½ hr');
  assert.equal(fmtMinutes(410), '6 hr 50 min');
  assert.equal(fmtMinutes(75), '1 hr 15 min');
});

test('splitAmount: the leading amount with its unit, and the rest', () => {
  assert.deepEqual(splitAmount('3 cups chicken broth'), ['3 cups', ' chicken broth']);
  assert.deepEqual(splitAmount('24 fl oz chicken broth'), ['24 fl oz', ' chicken broth']);
  assert.deepEqual(splitAmount('1 ½ cups rice'), ['1 ½ cups', ' rice']);
  assert.deepEqual(splitAmount('2–3 tbsp lime juice'), ['2–3 tbsp', ' lime juice']);
  assert.deepEqual(splitAmount('710 ml chicken broth'), ['710 ml', ' chicken broth']);
  assert.deepEqual(splitAmount('2 cans diced tomatoes (14.5 oz each)'), ['2 cans', ' diced tomatoes (14.5 oz each)']);
  assert.equal(splitAmount('Salt to taste'), null);
});

// ---- search ranking ----------------------------------------------------------

import { searchScore } from '../docs/js/cooking.js';

const R = (id, title, ingredients = [], instructions = [], extra = {}) => ({ id, title, ingredients, instructions, tags: [], ...extra });
const RANKED = [
  R(1, 'Beef Stew', ['1 lb beef'], ['Add a splash of lemon at the end.']),
  R(2, 'Garlic Chicken', ['2 tbsp lemon juice', '1 lb chicken']),
  R(3, 'Lemon Bars', ['1 cup sugar'], ['Bake.']),
  R(4, 'Chicken Soup', ['1 lb chicken', '4 cups broth']),
  R(5, 'Salad', ['lettuce'], [], { tags: ['lemony'] }),
];
const found = (search, sort = 'oldest') => filterRecipes(RANKED, { search, sort }).map((r) => r.id);

test('search: title matches first, then ingredients (and tags), then steps', () => {
  assert.deepEqual(found('lemon'), [3, 2, 5, 1]);
  assert.deepEqual(found('lemon', 'newest'), [3, 5, 2, 1], 'the chosen order settles ties');
});

test('search: steps are searched too, and every word must be somewhere', () => {
  assert.deepEqual(found('splash'), [1]);
  assert.deepEqual(found('chicken lemon'), [2]);
  assert.deepEqual(found('chicken broth'), [4]);
  assert.deepEqual(found('nothing-like-this'), []);
});

test('search: more of the words in the title ranks higher', () => {
  const list = [R(1, 'Chicken Bake', ['soup']), R(2, 'Chicken Soup', [])];
  assert.deepEqual(filterRecipes(list, { search: 'chicken soup' }).map((r) => r.id), [2, 1]);
});

test('search: a title that starts with the search, or has it as a word, comes first among title matches', () => {
  const list = [R(1, 'Pineapple Pie', []), R(2, 'Apple Pie', []), R(3, 'Easy Apple Crisp', [])];
  assert.deepEqual(filterRecipes(list, { search: 'apple' }).map((r) => r.id), [2, 3, 1]);
  assert.ok(searchScore(list[1], ['apple']) > searchScore(list[2], ['apple']));
  assert.ok(searchScore(list[2], ['apple']) > searchScore(list[0], ['apple']));
  assert.equal(searchScore(list[0], ['banana']), 0);
  assert.equal(searchScore(R(9, 'Odd (1+1) Dish'), ['(1+1)']) > 0, true, 'search text is not a pattern');
});

test('search: leaving something out still works alongside the ranking', () => {
  assert.deepEqual(found('lemon -chicken'), [3, 5, 1]);
});

// ---- recently viewed -------------------------------------------------------------

import { rememberView, recentRecipes } from '../docs/js/recent.js';

const memory = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), m }; };

test('recently viewed: newest first, no repeats, only recipes that still exist', () => {
  const store = memory();
  const list = [1, 2, 3, 4, 5].map((id) => ({ id, title: `R${id}` }));
  assert.deepEqual(recentRecipes(list, 3, store), []);
  for (const id of [1, 2, 3, 2, 4]) rememberView(id, store);
  assert.deepEqual(recentRecipes(list, 3, store).map((r) => r.id), [4, 2, 3]);
  rememberView('3', store);
  assert.deepEqual(recentRecipes(list, 3, store).map((r) => r.id), [3, 4, 2], 'an id from the address bar is the same recipe');
  assert.deepEqual(recentRecipes(list.filter((r) => r.id !== 4), 3, store).map((r) => r.id), [3, 2, 1], 'a deleted one leaves no gap');
});

test('recently viewed: keeps 10 and shrugs off a broken store', () => {
  const store = memory();
  for (let id = 1; id <= 15; id++) rememberView(id, store);
  assert.equal(JSON.parse(store.getItem('recentRecipes')).length, 10);
  store.setItem('recentRecipes', 'not json');
  assert.deepEqual(recentRecipes([{ id: 1 }], 3, store), []);
  rememberView(1, store);
  assert.deepEqual(recentRecipes([{ id: 1 }], 3, store).map((r) => r.id), [1]);
  assert.doesNotThrow(() => rememberView(2, { getItem: () => null, setItem: () => { throw new Error('full'); } }));
});

import { searchHint, canMake, commonFoods, mainFoods } from '../docs/js/cooking.js';
import { storedItem as itemOf } from '../docs/js/ingredients.js';

test('searchHint: says where the first word not in the title was found', () => {
  const r = { title: 'Garlic Chicken', ingredients: ['2 tbsp lemon juice'], tags: ['Weeknight'], description: 'A quick dinner for busy nights.', instructions: ['Sear it, then rest it for ten minutes before slicing thinly.'] };
  assert.deepEqual(searchHint(r, 'garlic'), { label: 'Title match', text: '' });
  assert.deepEqual(searchHint(r, 'chicken lemon'), { label: 'In ingredients:', text: '2 tbsp lemon juice' });
  assert.deepEqual(searchHint(r, 'weeknight'), { label: 'Tagged:', text: 'Weeknight' });
  assert.deepEqual(searchHint(r, 'busy'), { label: 'In the description:', text: 'A quick dinner for busy nights.' });
  assert.deepEqual(searchHint(r, 'ten'), { label: 'In the steps:', text: 'Sear it, then rest it for ten minutes before slicing thinly.' });
  assert.equal(searchHint(r, ''), null);
  assert.equal(searchHint(r, '-garlic'), null);
});

test('mainFoods and canMake: rank by fewest missing, staples ignored, only recipes using something you have', () => {
  const R = (id, lines) => ({ id, ingredient_items: lines.map(itemOf) });
  const a = R(1, ['2 lb chicken breast', '4 cloves garlic', '1 tsp salt']);
  const b = R(2, ['1 lb chicken thighs', '2 carrots', '1 onion']);
  const c = R(3, ['2 cups flour', '1 cup sugar']);
  assert.deepEqual(mainFoods(a), ['chicken breast', 'garlic']);
  const out = canMake([a, b, c], ['Chicken', ' garlic ']);
  assert.deepEqual(out.map((x) => [x.recipe.id, x.missing]), [[1, []], [2, ['carrot', 'onion']]]);
  assert.deepEqual(canMake([a], []), []);
});

test('commonFoods: the main foods used most, by their last two words', () => {
  const R = (lines) => ({ ingredient_items: lines.map(itemOf) });
  const foods = commonFoods([R(['2 lb boneless skinless chicken breast', '1 onion']), R(['1 lb chicken breast', '1 onion']), R(['1 lemon'])]);
  assert.deepEqual(foods, ['chicken breast', 'onion', 'lemon']);
});

test('swipeDirection: left is the next step, right the previous; taps, short and up-down drags are neither', () => {
  assert.equal(swipeDirection(-80, 10), 'next');
  assert.equal(swipeDirection(80, -10), 'prev');
  assert.equal(swipeDirection(-50, 0), 'next');
  assert.equal(swipeDirection(-49, 0), null);      // too short
  assert.equal(swipeDirection(0, 0), null);        // a tap
  assert.equal(swipeDirection(-80, 60), null);     // mostly scrolling
  assert.equal(swipeDirection(90, 60), 'prev');    // sideways enough
});
