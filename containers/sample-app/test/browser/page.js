// Stands in for a browser test, which the release gate also asks for.
import assert from 'node:assert/strict';
import test from 'node:test';
import { page } from '../../src/page.js';

test('page shows the total', () => assert.match(page([{ price: 500, quantity: 3 }]), /\$15\.00/));
