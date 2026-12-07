import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseIngredient, storedItem, describeItem, fixesFromStored, itemsForSave, headingOf } from '../docs/js/ingredients.js';

const e = (qty, unit, size, name, staple = false) => ({ qty, unit, size, name, staple });

test('parseIngredient: the lines from the write-up', () => {
  assert.deepEqual(parseIngredient('3 lb boneless skinless chicken breast'), e(3, 'lb', null, 'chicken breast'));
  assert.deepEqual(parseIngredient('2 cans (15 oz) great northern beans, drained and rinsed'), e(2, 'can', { qty: 15, unit: 'oz' }, 'great northern bean'));
  assert.deepEqual(parseIngredient('4 cloves garlic, minced'), e(4, 'clove', null, 'garlic'));
  assert.deepEqual(parseIngredient('1 jar (16 oz) salsa verde'), e(1, 'jar', { qty: 16, unit: 'oz' }, 'salsa verde'));
  assert.deepEqual(parseIngredient('1 cup 1% cottage cheese, blended smooth'), e(1, 'cup', null, 'cottage cheese'));
  assert.deepEqual(parseIngredient('1 lime, juiced'), e(1, null, null, 'lime'));
  assert.deepEqual(parseIngredient('Salt to taste'), e(null, null, null, 'salt', true));
  assert.equal(parseIngredient('For the sauce:'), null);
});

test('parseIngredient: ranges take the larger number; fractions and unicode', () => {
  assert.equal(parseIngredient('2-3 cloves garlic').qty, 3);
  assert.equal(parseIngredient('2 to 3 carrots').qty, 3);
  assert.equal(parseIngredient('1 1/2 cups rolled oats').qty, 1.5);
  assert.deepEqual(parseIngredient('½ cup frozen corn'), e(0.5, 'cup', null, 'frozen corn'));
});

test('parseIngredient: a whole number then a unicode fraction, with or without a space', () => {
  assert.deepEqual(parseIngredient('1 ½ cups milk'), e(1.5, 'cup', null, 'milk'));
  assert.deepEqual(parseIngredient('1½ cups milk'), e(1.5, 'cup', null, 'milk'));
  assert.equal(parseIngredient('2 ¼ tsp yeast').qty, 2.25);
});

test('parseIngredient: a dozen is twelve', () => {
  assert.deepEqual(parseIngredient('1 dozen eggs'), e(12, null, null, 'egg'));
  assert.deepEqual(parseIngredient('a dozen large eggs'), e(12, null, null, 'egg'));
  assert.equal(parseIngredient('2 dozen tortillas').qty, 24);
});

test('parseIngredient: "cooked" stays in the name, as it weighs a third of dry', () => {
  assert.deepEqual(parseIngredient('2 cups cooked rice'), e(2, 'cup', null, 'cooked rice'));
  assert.deepEqual(parseIngredient('1 cup diced cooked chicken'), e(1, 'cup', null, 'cooked chicken'));
});

test('parseIngredient: juice of a fruit is the fruit; zest of one is its zest', () => {
  assert.deepEqual(parseIngredient('juice of 2 limes'), e(2, null, null, 'lime'));
  assert.deepEqual(parseIngredient('zest of 1 lemon'), e(1, null, null, 'lemon zest'));
  assert.deepEqual(parseIngredient('Zest from one orange'), e(1, null, null, 'orange zest'));
});

test('parseIngredient: unit spellings all become the standard ones', () => {
  assert.equal(parseIngredient('2 Tbsp olive oil').unit, 'tbsp');
  assert.equal(parseIngredient('2 tablespoons honey').unit, 'tbsp');
  assert.equal(parseIngredient('1 T honey').unit, 'tbsp');
  assert.equal(parseIngredient('1 t vanilla extract').unit, 'tsp');
  assert.equal(parseIngredient('16 fl oz milk').unit, 'fl oz');
  assert.equal(parseIngredient('2 lbs ground turkey').unit, 'lb');
  assert.equal(parseIngredient('1 packet taco seasoning').unit, 'package');
  assert.deepEqual(parseIngredient('a pinch of salt'), e(1, 'pinch', null, 'salt', true));
});

test('parseIngredient: container sizes before or after the container, in words too', () => {
  assert.deepEqual(parseIngredient('1 (14.5 oz) can diced tomatoes'), e(1, 'can', { qty: 14.5, unit: 'oz' }, 'diced tomato'));
  assert.deepEqual(parseIngredient('two 12 ounce cans evaporated milk'), e(2, 'can', { qty: 12, unit: 'oz' }, 'evaporated milk'));
  assert.deepEqual(parseIngredient('1 can (13.5 fl oz) coconut milk'), e(1, 'can', { qty: 13.5, unit: 'fl oz' }, 'coconut milk'));
  assert.deepEqual(parseIngredient('1 can black beans or kidney beans'), e(1, 'can', null, 'black bean'));
});

test('parseIngredient: names lose prep words, sizes, alternatives and plurals', () => {
  assert.equal(parseIngredient('2 poblano peppers (or green bell peppers), diced').name, 'poblano pepper');
  assert.equal(parseIngredient('1 medium sweet potato, cubed').name, 'sweet potato');
  assert.equal(parseIngredient('2 large eggs').name, 'egg');
  assert.equal(parseIngredient('2 cups cherry tomatoes').name, 'cherry tomato');
  assert.equal(parseIngredient('1 cup blueberries').name, 'blueberry');
  assert.equal(parseIngredient('4 peaches, sliced').name, 'peach');
  assert.equal(parseIngredient('2 cups baby spinach leaves').name, 'baby spinach leaf');
  assert.equal(parseIngredient('3 cups chicken broth').name, 'chicken broth');
  assert.equal(parseIngredient('1 cup hummus').name, 'hummus');
  assert.equal(parseIngredient('Cooked rice').name, 'cooked rice');
  assert.equal(parseIngredient('2 cans diced green chiles').name, 'diced green chile');
});

test('parseIngredient: staples are salt, pepper, water, oil and dried spices', () => {
  for (const line of ['1 tsp salt', '1/2 tsp black pepper', '1 cup water', '1 tbsp olive oil', '1 tsp ground cumin',
    '1 tsp dried oregano', '2 tsp chili powder', 'Salt and pepper, to taste']) {
    assert.equal(parseIngredient(line).staple, true, line);
  }
  for (const line of ['1 cup sugar', '3 lb chicken breast', '1 jar salsa verde']) {
    assert.equal(parseIngredient(line).staple, false, line);
  }
});

test('parseIngredient: blank lines and headers are null; nothing-left lines have no name', () => {
  assert.equal(parseIngredient(''), null);
  assert.equal(parseIngredient('   '), null);
  assert.equal(parseIngredient('Topping:'), null);
  assert.equal(parseIngredient('(optional)').name, '');
  assert.equal(storedItem('(optional)'), null);
  assert.equal(storedItem('For the sauce:'), null);
  assert.deepEqual(storedItem('1 lime, juiced'), e(1, null, null, 'lime'));
});

test('parseIngredient: tricky lines from the real recipes', () => {
  assert.deepEqual(parseIngredient('1 lb ground turkey (white meat, dark meat, or a combination)'), e(1, 'lb', null, 'ground turkey'));
  assert.deepEqual(parseIngredient('1 can water chestnuts, drained and chopped (8-ounce)'), e(1, 'can', { qty: 8, unit: 'oz' }, 'water chestnut'));
  assert.deepEqual(parseIngredient('2 can no-salt-added black beans, rinsed (15-ounce)'), e(2, 'can', { qty: 15, unit: 'oz' }, 'no-salt-added black bean'));
  assert.deepEqual(parseIngredient('1 oz packet ranch dressing mix (2.5 tbsp)'), e(1, 'package', { qty: 1, unit: 'oz' }, 'ranch dressing mix'));
  assert.deepEqual(parseIngredient('1 16 oz. container cottage cheese'), e(1, 'package', { qty: 16, unit: 'oz' }, 'cottage cheese'));
  assert.deepEqual(parseIngredient('1 15 oz. can corn, drained'), e(1, 'can', { qty: 15, unit: 'oz' }, 'corn'));
  assert.deepEqual(parseIngredient('1 12-14 pound whole packer brisket'), e(1, null, { qty: 14, unit: 'lb' }, 'whole packer brisket'));
  assert.deepEqual(parseIngredient('Juice from 1 lime (2 tbsp)'), e(1, null, null, 'lime'));
  assert.deepEqual(parseIngredient('Juice of 1 lime'), e(1, null, null, 'lime'));
  assert.deepEqual(parseIngredient('1 gallon milk'), e(16, 'cup', null, 'milk'));
  assert.deepEqual(parseIngredient('1/2 c honey'), e(0.5, 'cup', null, 'honey'));
  assert.deepEqual(parseIngredient('1/ 2 tsp cinnamon'), e(0.5, 'tsp', null, 'cinnamon', true));
  assert.deepEqual(parseIngredient('Pinch of salt'), e(1, 'pinch', null, 'salt', true));
  assert.equal(parseIngredient('Splash of vanilla').name, 'vanilla');
  assert.equal(parseIngredient('1 cup firmly packed brown sugar').name, 'brown sugar');
  assert.equal(parseIngredient('1/2 jalapeño - no seeds for mild or add for kick').name, 'jalapeño');
  assert.equal(parseIngredient('2 Tablespoons garlic powder ((optional))').name, 'garlic powder');
  assert.equal(parseIngredient('1 large onion (diced (2 cups))').name, 'onion');
  assert.equal(parseIngredient('1 teaspoon vanilla extract¹').name, 'vanilla extract');
  assert.equal(parseIngredient('3 tablespoons cornstarch dissolved in 2 tablespoons water').name, 'cornstarch');
  assert.equal(parseIngredient('1 cup maple syrup (I did 3/4c maple syrup and) 1/2 cup Allulose)').name, 'maple syrup');
  assert.equal(parseIngredient('2 scoops  Clean Simple Eats vanilla protein powder').name, 'clean simple eats vanilla protein powder');
  assert.equal(parseIngredient('1/4 cup kalamata olives, halved').name, 'kalamata olive');
  assert.equal(parseIngredient('1/4 cup coconut aminos').name, 'coconut aminos');
  assert.equal(parseIngredient('4 cloves or 1/2 teaspoon ground clove').name, '');
  assert.equal(parseIngredient('2 tablespoons baking powder or 1.5 teaspoons baking soda').name, 'baking powder');
  assert.equal(parseIngredient('⅓ cup crumbled queso fresco').qty, 0.333);
});

test('parseIngredient: "or" keeps the first choice, unless it only describes the noun after it', () => {
  assert.equal(parseIngredient('3 cups red or russet potatoes (chopped)').name, 'red potato');
  assert.equal(parseIngredient('chopped or sliced radishes').name, 'radish');
  assert.equal(parseIngredient('2 Tablespoons melted butter or coconut oil').name, 'butter');
  assert.equal(parseIngredient('1/2 cup milk or alternative milk').name, 'milk');
  assert.equal(parseIngredient('6 large lettuce or cabbage leaves').name, 'lettuce');
});

test('parseIngredient: a label before the ingredient is dropped', () => {
  assert.deepEqual(parseIngredient('Sauce: 1 cup 1% cottage cheese'), e(1, 'cup', null, 'cottage cheese'));
  assert.deepEqual(parseIngredient('To serve: 1/2 cup reduced-fat feta, crumbled'), e(0.5, 'cup', null, 'reduced-fat feta'));
  assert.equal(parseIngredient('Optional: quinoa or farro').name, 'quinoa');
  assert.equal(parseIngredient('Optional topping: plain nonfat Greek yogurt instead of sour cream').name, 'plain nonfat greek yogurt');
});

test('parseIngredient: ground meat is not a staple; ground and dried spices are', () => {
  assert.equal(parseIngredient('1 pound ground beef').staple, false);
  assert.equal(parseIngredient('1 lb ground turkey').staple, false);
  assert.equal(parseIngredient('1/4 teaspoon ground ginger').staple, true);
  assert.equal(parseIngredient('1-2 teaspoons dried basil').staple, true);
});

test('itemsForSave: one entry per line in order, null for headers and unreadable lines', () => {
  const lines = ['For the chili:', '3 lb chicken breast', '1 lime, juiced', '(optional)'];
  assert.deepEqual(itemsForSave(lines), [null, e(3, 'lb', null, 'chicken breast'), e(1, null, null, 'lime'), null]);
});

test('itemsForSave: a hand fix wins for its line, and goes away when the line text changes', () => {
  const fix = e(2, 'can', { qty: 4, unit: 'oz' }, 'green chile');
  const fixes = { '2 cans diced green chiles': fix };
  assert.deepEqual(itemsForSave(['2 cans diced green chiles'], fixes), [fix]);
  assert.deepEqual(itemsForSave(['3 cans diced green chiles'], fixes), [storedItem('3 cans diced green chiles')]);
  // A fix that clears the name saves as null, like a line that can't be read.
  assert.deepEqual(itemsForSave(['1 lime'], { '1 lime': e(1, null, null, '') }), [null]);
});

test('fixesFromStored: only entries that differ from the parser are fixes, keyed by line text', () => {
  const lines = ['3 lb chicken breast', '2 cans diced green chiles'];
  const fix = e(2, 'can', { qty: 4, unit: 'oz' }, 'green chile');
  const stored = [storedItem('3 lb chicken breast'), fix];
  assert.deepEqual(fixesFromStored(lines, stored), { '2 cans diced green chiles': fix });
  assert.deepEqual(fixesFromStored(lines, null), {});
  // Round trip: saving with those fixes gives back what was stored.
  assert.deepEqual(itemsForSave(lines, fixesFromStored(lines, stored)), stored);
});

test('describeItem: the grey line under each ingredient box', () => {
  assert.equal(describeItem(parseIngredient('2 cans (15 oz) great northern beans')), '2 can (15 oz) · great northern bean');
  assert.equal(describeItem(parseIngredient('1 lime, juiced')), '1 · lime');
  assert.equal(describeItem(parseIngredient('Salt to taste')), 'salt · staple');
  assert.equal(describeItem(parseIngredient('1 1/2 cups rolled oats')), '1.5 cup · rolled oats');
  assert.equal(describeItem(null), '');
});

test('headingOf: a line ending in a colon with no amount is a section heading, shown without the colon', () => {
  assert.equal(headingOf('Creamy Pesto Sauce:'), 'Creamy Pesto Sauce');
  assert.equal(headingOf('  For the sauce :  '), 'For the sauce');
  assert.equal(headingOf('- To Finish:'), 'To Finish');
  assert.equal(headingOf('1/2 cup pesto'), null);
  assert.equal(headingOf('Sauce: 1 cup yogurt'), null, 'a label before an ingredient is not a heading');
  assert.equal(headingOf('Makes 2 cups:'), 'Makes 2 cups', 'a number further on is still a heading');
  assert.equal(headingOf('For the 9x13 pan:'), 'For the 9x13 pan');
  assert.equal(headingOf('1st layer:'), '1st layer');
  assert.equal(headingOf('Topping (makes ½ cup):'), 'Topping (makes ½ cup)');
  assert.equal(headingOf('¾ cup water, mixed with:'), null, 'a leading amount means it is an ingredient line');
  assert.equal(headingOf('2 eggs, beaten:'), null);
  assert.equal(parseIngredient('For the 9x13 pan:'), null);
  assert.equal(parseIngredient('¾ cup water, mixed with:').name, 'water');
  assert.equal(headingOf(':'), null);
  assert.equal(headingOf(null), null);
  assert.equal(parseIngredient('Creamy Pesto Sauce:'), null, 'and the reader skips it');
});

test('parseIngredient: a second amount of the same kind is added on, in the first one\'s unit', () => {
  assert.deepEqual(parseIngredient('1 lb 4 oz ground beef'), { qty: 1.25, unit: 'lb', size: null, name: 'ground beef', staple: false });
  assert.equal(parseIngredient('1 lb plus 4 oz ground beef').qty, 1.25);
  assert.deepEqual([parseIngredient('200 g + 50 g sugar').qty, parseIngredient('200 g + 50 g sugar').name], [250, 'sugar']);
  const flour = parseIngredient('1 cup plus 2 tablespoons flour');
  assert.deepEqual([flour.qty, flour.unit, flour.name], [1.125, 'cup', 'flour']);
  assert.equal(parseIngredient('2 tbsp 1% milk').qty, 2, 'a number that isn\'t an amount is left alone');
});

test('parseIngredient: "dozen eggs" with no number is twelve', () => {
  assert.deepEqual([parseIngredient('dozen eggs').qty, parseIngredient('dozen eggs').name], [12, 'egg']);
});
