import assert from 'node:assert/strict';
import test from 'node:test';
import { format, total } from '../src/cart.js';

test('total counts quantities', () => {
  assert.equal(total([{ price: 250, quantity: 2 }, { price: 100, quantity: 1 }]), 600);
  assert.equal(total([]), 0);
});
test('format shows dollars', () => assert.equal(format(1234), '$12.34'));
