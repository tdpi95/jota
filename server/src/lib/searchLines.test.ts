import assert from 'node:assert/strict';
import { test } from 'node:test';

import { findMatchLines } from './searchLines.js';

test('findMatchLines reports the 1-based line and highlight ranges of a hit', () => {
  const { matches, total } = findMatchLines('first line\nsecond has Zagoo inside\nthird', 'zago');
  assert.equal(total, 1);
  assert.equal(matches.length, 1);
  assert.equal(matches[0].line, 2);
  const [[start, end]] = matches[0].ranges;
  assert.equal(matches[0].text.slice(start, end), 'Zago');
});

test('findMatchLines prefers a line containing every term over one containing just one', () => {
  const body = 'bank only here\nnothing\nthe bank vpn line\nvpn only';
  const { matches, total } = findMatchLines(body, 'bank vpn');
  assert.equal(total, 1);
  assert.equal(matches[0].line, 3);
});

test('findMatchLines falls back to any-term lines when the terms are spread across lines', () => {
  const { matches } = findMatchLines('alpha here\n\nbeta there', 'alpha beta');
  assert.deepEqual(matches.map((m) => m.line), [1, 3]);
});

test('findMatchLines is diacritic- and case-insensitive and keeps offsets on the original text', () => {
  const { matches } = findMatchLines('Quán Cà Phê ngon', 'ca phe');
  assert.equal(matches[0].line, 1);
  assert.deepEqual(
    matches[0].ranges.map(([a, b]) => matches[0].text.slice(a, b)),
    ['Cà', 'Phê'],
  );
});

test('findMatchLines caps matches at three but still counts them all', () => {
  const { matches, total } = findMatchLines('x\nx\nx\nx\nx', 'x');
  assert.equal(matches.length, 3);
  assert.equal(total, 5);
});

test('findMatchLines excerpts a long line around the hit with ellipses', () => {
  const line = `${'a'.repeat(300)} needle ${'b'.repeat(300)}`;
  const { matches } = findMatchLines(line, 'needle');
  const { text, ranges } = matches[0];
  assert.ok(text.startsWith('…') && text.endsWith('…'));
  assert.ok(text.length < 250);
  assert.equal(text.slice(ranges[0][0], ranges[0][1]), 'needle');
});

test('findMatchLines never matches inside an encrypted token but keeps later line numbers', () => {
  const body = 'before `jota-enc:v1:abc:secretzzz` after\nreal secretzzz line';
  const { matches } = findMatchLines(body, 'secretzzz');
  assert.deepEqual(matches.map((m) => m.line), [2]);
});

test('findMatchLines returns nothing for a blank query or no hit', () => {
  assert.deepEqual(findMatchLines('abc', '   '), { matches: [], total: 0 });
  assert.deepEqual(findMatchLines('abc', 'zzz'), { matches: [], total: 0 });
});
