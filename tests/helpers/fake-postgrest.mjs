/**
 * A tiny PostgREST look-alike over in-memory tables, for code that takes a
 * supabase-js client: it applies the filters the code asks for and nothing
 * else, so a missing filter shows up as a wrong answer. `canWrite(table, op,
 * row)` stands in for the database's row rules on writes: an insert it refuses
 * errors as RLS does, and an update skips the rows it refuses, as RLS does.
 * `rpcs` holds what each database function answers, or a function of its arguments.
 */
export function fakeDb(tables, { canWrite = () => true, rpcs = {} } = {}) {
  const writes = [];
  let nextId = 1000;

  function from(table) {
    const filters = [];
    const order = [];
    let limit = Infinity;
    let op = { kind: 'select' };
    let returning = false;
    let single = false;
    let columns = null;
    const pick = (r) => (columns ? Object.fromEntries(columns.map((c) => [c, r[c]])) : { ...r });

    // % and _ are wildcards; a backslash makes the next character plain, as in Postgres.
    const like = (pattern) => {
      let re = '';
      for (let i = 0; i < pattern.length; i++) {
        const ch = pattern[i];
        if (ch === '\\' && i + 1 < pattern.length) re += pattern[++i].replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        else if (ch === '%') re += '.*';
        else if (ch === '_') re += '.';
        else re += ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      }
      return new RegExp(`^${re}$`, 'is');
    };
    const q = {
      select(cols = '*') {
        returning = true;
        columns = cols === '*' ? null : cols.split(',').map((c) => c.trim());
        return q;
      },
      eq(c, v) { filters.push((r) => r[c] === v); return q; },
      neq(c, v) { filters.push((r) => r[c] !== v); return q; },
      lt(c, v) { filters.push((r) => r[c] != null && r[c] < v); return q; },
      ilike(c, pattern) { const re = like(pattern); filters.push((r) => re.test(r[c] ?? '')); return q; },
      contains(c, vs) { filters.push((r) => vs.every((v) => (r[c] ?? []).includes(v))); return q; },
      or(expr) {
        const parts = expr.split(',').map((p) => {
          const [c, operator, ...rest] = p.split('.');
          if (operator !== 'ilike') throw new Error(`fake: or ${operator}`);
          return [c, like(rest.join('.'))];
        });
        filters.push((r) => parts.some(([c, re]) => re.test(r[c] ?? '')));
        return q;
      },
      order(c, { ascending = true } = {}) { order.push([c, ascending]); return q; },
      limit(n) { limit = n; return q; },
      insert(row) { op = { kind: 'insert', row }; returning = false; return q; },
      update(patch) { op = { kind: 'update', patch }; returning = false; return q; },
      single() { single = true; return q; },
      then(resolve, reject) { return Promise.resolve().then(run).then(resolve, reject); },
    };

    function run() {
      const list = (tables[table] ??= []);
      if (op.kind === 'insert') {
        if (!canWrite(table, 'insert', op.row)) {
          return { data: null, error: { message: 'new row violates row-level security policy for table "recipes"' } };
        }
        const row = { id: nextId++, ...op.row };
        list.push(row);
        writes.push({ table, kind: 'insert', row });
        const data = returning ? pick(row) : null;
        return { data: single ? data : data && [data], error: null };
      }
      let rows = list.filter((r) => filters.every((f) => f(r)));
      if (op.kind === 'update') {
        rows = rows.filter((r) => canWrite(table, 'update', r));
        for (const r of rows) Object.assign(r, op.patch);
        writes.push({ table, kind: 'update', patch: op.patch, ids: rows.map((r) => r.id) });
        return { data: returning ? rows.map(pick) : null, error: null };
      }
      for (const [c, asc] of [...order].reverse()) {
        rows = [...rows].sort((a, b) => (a[c] === b[c] ? 0 : (a[c] < b[c] ? -1 : 1)) * (asc ? 1 : -1));
      }
      rows = rows.slice(0, limit).map(pick);
      return { data: single ? rows[0] ?? null : rows, error: null };
    }
    return q;
  }

  // A function in `rpcs` answers from the arguments it's called with.
  const rpc = async (name, args) => {
    if (!(name in rpcs)) return { data: null, error: { message: `no function ${name}` } };
    return { data: typeof rpcs[name] === 'function' ? rpcs[name](args) : rpcs[name], error: null };
  };

  return { from, rpc, writes };
}
