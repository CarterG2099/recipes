/**
 * Every Edge Function file at least parses.
 *
 * The index.ts files can't be imported here (`jsr:` and https imports,
 * Deno.serve at the top), so a mistake that stops one loading, like a name
 * declared twice in one function, passes every other test and only shows up as
 * BOOT_ERROR once deployed. That happened to Plates' lookup-usda. This strips
 * the types the way Node does and asks Node to parse what's left.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { stripTypeScriptTypes } from 'node:module';

const root = new URL('../supabase/functions/', import.meta.url);
const files = [];
for (const dir of await readdir(root, { withFileTypes: true })) {
  if (!dir.isDirectory()) continue;
  for (const name of await readdir(new URL(`${dir.name}/`, root))) {
    if (/\.(ts|js)$/.test(name)) files.push(`${dir.name}/${name}`);
  }
}

test('there are Edge Function files to check', () => {
  assert.ok(files.includes('estimate-nutrition/index.ts'));
});

for (const file of files) {
  test(`${file} parses`, async () => {
    const source = await readFile(new URL(file, root), 'utf8');
    const js = file.endsWith('.ts') ? stripTypeScriptTypes(source) : source;
    const run = spawnSync(process.execPath, ['--check', '--input-type=module'], { input: js, encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr.split('\n').slice(0, 4).join('\n'));
  });
}
