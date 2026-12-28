/**
 * notes.js — the kitchen notes page's text handling. Pure, so it is tested; the
 * network and the DOM stay in pages/notes.js.
 *
 * A note is a titled section of short tips, kept as one string per tip.
 */

/** Longest lead-in that still reads as one ("Casein / whey-casein blend"). */
const MAX_LEAD = 60;

/**
 * A tip split at its first colon into a lead-in, shown bold so the eye can
 * scan down them, and the rest: "Whey: dries and toughens..." ->
 * { lead: 'Whey', rest: 'dries and toughens...' }. A tip with no short
 * lead-in is all rest.
 */
export function tipParts(tip) {
  const s = String(tip ?? '').trim();
  const at = s.indexOf(':');
  if (at > 0 && at <= MAX_LEAD && s.slice(at + 1).trim()) {
    return { lead: s.slice(0, at).trim(), rest: s.slice(at + 1).trim() };
  }
  return { lead: '', rest: s };
}

/** The edit box's text as tips: one a line, list dashes and bullets dropped, blank lines skipped. */
export function tipsFromText(text) {
  return String(text ?? '')
    .split('\n')
    .map((l) => l.trim().replace(/^[-*•]\s+/, '').trim())
    .filter(Boolean);
}

/** Tips as the edit box shows them. */
export function textFromTips(tips) {
  return (tips || []).join('\n');
}

/**
 * The position changes for moving notes[index] one place up (-1) or down (+1):
 * [{ id, position }] for each note that moves, empty at either end. Positions
 * are given as the notes' order, so gaps and ties left by older rows sort out.
 */
export function moves(notes, index, dir) {
  const to = index + dir;
  if (!notes?.[index] || !notes[to]) return [];
  const order = notes.map((n) => n.id);
  [order[index], order[to]] = [order[to], order[index]];
  return order
    .map((id, position) => ({ id, position }))
    .filter(({ id, position }) => notes.find((n) => n.id === id).position !== position);
}
