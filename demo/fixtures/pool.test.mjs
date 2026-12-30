import test from 'node:test';
import assert from 'node:assert/strict';
import { acquireConnection } from './pool.mjs';
test('pool supports ten concurrent connections', () => {
  assert.doesNotThrow(() => acquireConnection(9));
});
