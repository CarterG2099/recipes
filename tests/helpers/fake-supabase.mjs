/**
 * A stand-in Supabase client for page and module tests.
 */

/** A stand-in Supabase client: records each call, answers from `answers`. */
export function fakeSupabase(answers = {}) {
  const calls = [];
  const query = (schema, table) => {
    const q = { schema, table, steps: [] };
    calls.push(q);
    const chain = new Proxy({}, {
      get(_, name) {
        if (name === 'then') {
          const res = answers[`${schema}.${table}`] ?? { data: [], error: null };
          return (ok, bad) => Promise.resolve(typeof res === 'function' ? res(q) : res).then(ok, bad);
        }
        return (...args) => { q.steps.push([name, ...args]); return chain; };
      },
    });
    return chain;
  };
  const client = {
    calls,
    auth: { getSession: async () => ({ data: { session: answers.signedOut ? null : { user: { email: 'Me@Example.com' } } } }) },
    from: (t) => query('public', t),
    rpc: async (fn) => { calls.push({ schema: 'public', rpc: fn }); return answers[`public.rpc.${fn}`] ?? { data: null, error: null }; },
    schema: (s) => ({
      from: (t) => query(s, t),
      rpc: async (fn) => { calls.push({ schema: s, rpc: fn }); return answers[`${s}.rpc.${fn}`] ?? { data: null, error: null }; },
    }),
  };
  return client;
}
