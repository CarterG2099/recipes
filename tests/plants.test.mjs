import { test } from 'node:test';
import assert from 'node:assert/strict';
import { plantsInLine, plantCount } from '../docs/js/plants.js';

const names = (line) => plantsInLine(line).map((p) => p.plant).sort();

test('plantsInLine: plain ingredients, with amounts and prep words around them', () => {
  assert.deepEqual(names('1 onion, diced'), ['onion']);
  assert.deepEqual(names('2 cans (15 oz) great northern beans, drained and rinsed'), ['white beans']);
  assert.deepEqual(names('4 cloves garlic, minced'), ['garlic']);
  assert.deepEqual(names('1 lime, juiced'), ['lime']);
  assert.deepEqual(names('2 cups cherry tomatoes'), ['tomato']);
  assert.deepEqual(names('1 jar (12 oz) roasted red peppers, drained'), ['bell pepper']);
});

test('plantsInLine: seasonings and pantry items that only sound like plants', () => {
  for (const line of [
    '2 tsp lemon pepper seasoning', '1 tsp lemon-pepper', '1 tsp garlic powder', '1/2 tsp onion powder',
    '1 tbsp chili powder', '1/2 tsp red pepper flakes', '1/4 tsp crushed red pepper', '1/2 tsp black pepper',
    '1 tsp ground black pepper', 'pinch of cayenne pepper', '1 tbsp olive oil', '2 tbsp vegetable oil',
    '4 cups vegetable broth', '2 tbsp apple cider vinegar', '1 tbsp rice vinegar', '2 tbsp soy sauce',
    '1 tbsp cornstarch', '1 can cream of mushroom soup', '1 can coconut milk', '1 cup almond milk',
    '1 tsp vanilla extract', '2 tbsp maple syrup', '1 tsp pumpkin pie spice', '1/2 tsp celery salt',
    '1 cup pepper jack, shredded', '1 tsp salt and pepper', '2 tsp cumin', '1 tsp dried oregano',
  ]) {
    assert.deepEqual(names(line), [], line);
  }
});

test('plantsInLine: the longer name wins, so the shorter one inside it is not counted too', () => {
  assert.deepEqual(names('2 sweet potatoes, cubed'), ['sweet potato']);
  assert.deepEqual(names('12 oz green beans'), ['green beans']);
  assert.deepEqual(names('2 cups cauliflower rice'), ['cauliflower']);
  assert.deepEqual(names('1/4 cup peanut butter'), ['peanut']);
  assert.deepEqual(names('1 butternut squash'), ['squash']);
  assert.deepEqual(names('1 cup almond flour'), ['almond']);
  assert.deepEqual(names('8 corn tortillas'), ['corn']);
  assert.deepEqual(names('1/4 cup pumpkin seeds'), ['pumpkin seeds']);
  assert.deepEqual(names('2 cups pineapple chunks'), ['pineapple']);
  assert.deepEqual(names('1 grapefruit'), ['grapefruit']);
  assert.deepEqual(names('1 eggplant'), ['eggplant']);
  assert.deepEqual(names('1/4 tsp nutmeg'), []);
  assert.deepEqual(names('2 poblano peppers'), ['poblano']);
  assert.deepEqual(names('2 chipotle peppers in adobo'), ['chipotle']);
  assert.deepEqual(names('1 jar (16 oz) salsa verde'), ['tomatillo']);
  assert.deepEqual(names('3 green onions'), ['green onion']);
  assert.deepEqual(names('1 can chickpeas'), ['chickpeas']);
  assert.deepEqual(names('1 banana pepper'), ['banana pepper']);
});

test('plantsInLine: a line with two plants, accents, and only the first of an "or"', () => {
  assert.deepEqual(names('1 tbsp lemon juice and 2 tbsp olive oil, plus 1 zucchini'), ['lemon', 'zucchini']);
  assert.deepEqual(names('2 jalapeños, seeded'), ['jalapeño']);
  assert.deepEqual(names('2 cups broccoli or cauliflower'), ['broccoli']);
  assert.deepEqual(names('2 poblano peppers (or green bell peppers), diced'), ['poblano']);
});

test('plantsInLine: "or" between describing words keeps the plant after it', () => {
  assert.deepEqual(names('3 cups red or russet potatoes (chopped)'), ['potato']);
  assert.deepEqual(names('1 pound stew meat or chuck roast'), []);
});

test('plantsInLine: gnocchi is potato, and mirepoix is onion, celery and carrot', () => {
  assert.deepEqual(names('two 1 lb. packages gnocchi (about 4 cups)'), ['potato']);
  assert.deepEqual(names('2 cups mirepoix (just a simple mixture of chopped onions, celery, and carrots)'), ['carrot', 'celery', 'onion']);
});

test('plantCount: counts each plant once and totals by kind', () => {
  const chili = [
    '3 lb boneless skinless chicken breast', '2 cans (15 oz) great northern beans, drained and rinsed',
    '3 cups chicken bone broth', '1 onion, diced', '2 poblano peppers (or green bell peppers), diced',
    '1 cup frozen corn', '2 cans (4 oz) diced green chiles', '4 cloves garlic, minced', '2 tsp cumin',
    '1 tsp dried oregano', '1 tsp chili powder', '1 tsp salt', '1 cup 1% cottage cheese, blended smooth', '1 lime, juiced',
  ];
  const r = plantCount(chili);
  assert.equal(r.total, 7);
  assert.deepEqual(r.counts, { veg: 5, fruit: 1, grain: 0, legume: 1, nut: 0 });
  assert.deepEqual(r.plants.map((p) => p.plant).sort(), ['corn', 'garlic', 'green chile', 'lime', 'onion', 'poblano', 'white beans']);
});

test('plantCount: the same plant in several lines counts once', () => {
  const r = plantCount(['2 cans diced tomatoes', '2 tbsp tomato paste', '1 cup cherry tomatoes', '1 lemon', 'juice of 1 lemon']);
  assert.equal(r.total, 2);
  assert.deepEqual(r.counts, { veg: 1, fruit: 1, grain: 0, legume: 0, nut: 0 });
});

test('plantCount: grains, nuts and seeds', () => {
  const r = plantCount(['1 cup rolled oats', '1 cup brown rice', '8 oz whole wheat pasta', '1/4 cup walnuts', '2 tbsp chia seeds', '1 tbsp tahini']);
  assert.deepEqual(r.counts, { veg: 0, fruit: 0, grain: 3, legume: 0, nut: 3 });
});

test('plantCount: nothing, or no plants, is zero', () => {
  assert.equal(plantCount([]).total, 0);
  assert.equal(plantCount(null).total, 0);
  assert.equal(plantCount(['2 lb chicken breast', '1 cup Greek yogurt', '1 tsp salt']).total, 0);
});

test('plantCount: section headings are not plants', () => {
  const r = plantCount(['Lemon Garlic Sauce:', '1 cup yogurt', 'Tomato Salad:', '1 cup cottage cheese']);
  assert.equal(r.total, 0);
  assert.deepEqual(plantsInLine('For the tomato topping:'), []);
});
