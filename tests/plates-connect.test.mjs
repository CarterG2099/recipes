/**
 * plates-connect.html passes Plates' Claude-connector sign-in on to Plates.
 * Supabase sends it here because this is the shared project's Site URL.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const html = await readFile(new URL('../docs/plates-connect.html', import.meta.url), 'utf8');
const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];

function open(search) {
  let went = null;
  const location = { search, replace: (to) => { went = to; } };
  vm.runInNewContext(script, { location, URLSearchParams, encodeURIComponent });
  return went;
}

test('the request goes on to Plates\' connection page, and only there', () => {
  assert.equal(open('?authorization_id=abc-123'), 'https://plates.cartergividen.com/connect.html?authorization_id=abc-123');
  assert.equal(open('?authorization_id=a%26b&next=https://evil.example'),
    'https://plates.cartergividen.com/connect.html?authorization_id=a%26b', 'nothing else is carried along');
  assert.equal(open(''), 'https://plates.cartergividen.com/connect.html');
});
