import { test } from 'node:test';
import assert from 'node:assert/strict';
import { newer, next, short } from '../src/version.js';

test('versions count 1.2, 1.3 … 1.9, 2.0, and every installed app sees each one as newer', () => {
  assert.equal(next('v1.1.22'), '1.2');
  let v = '1.1.22'; const seen = [];
  for (let i = 0; i < 10; i++) {
    const n = next(v);
    // The app knows itself as 1.2.0; GitHub calls the release 1.2.
    assert.ok(newer(n, v) && newer(n, `${v}.0`), `${n} after ${v}`);
    assert.ok(newer(n, '1.1.20'), 'also from the version installed before this change');
    assert.ok(!newer(n, `${n}.0`), 'no update to the version you already have');
    seen.push(n); v = n;
  }
  assert.deepEqual(seen, ['1.2', '1.3', '1.4', '1.5', '1.6', '1.7', '1.8', '1.9', '2.0', '2.1']);
  assert.deepEqual(['1.2.0', 'v1.2.0', '1.1.20', '2.0.0', '2.0'].map(short), ['1.2', '1.2', '1.1.20', '2.0', '2.0']);
  assert.throws(() => next(''));
});
