/**
 * heading.js — section headings among a recipe's ingredient lines. Kept on its
 * own, with no imports, so both the parser (ingredients.js) and the plant count
 * (plants.js) can use it without importing each other.
 */

// A leading amount ("¾ cup water, mixed with:") makes it an ingredient line; an
// ordinal ("1st layer:") or a number further on ("For the 9x13 pan:") doesn't.
const LEADING_AMOUNT = /^(?:\d(?!\d*(?:st|nd|rd|th)\b)|[¼½¾⅐-⅞])/i;

/**
 * A section heading among the ingredients ("Creamy Pesto Sauce:", "For the
 * sauce:"): a line ending in a colon that doesn't start with an amount. Its
 * text without the colon, or null for an ordinary line.
 */
export function headingOf(line) {
  const s = String(line ?? '').trim().replace(/^[-*•]\s*/, '');
  if (!/:\s*$/.test(s) || LEADING_AMOUNT.test(s)) return null;
  return s.replace(/\s*:\s*$/, '') || null;
}
