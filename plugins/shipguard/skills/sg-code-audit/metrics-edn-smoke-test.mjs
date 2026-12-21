#!/usr/bin/env node
import assert from 'node:assert/strict';
import { MAX_METRICS_BYTES, parseMetrics } from './metrics-edn.mjs';

const crap = parseMetrics('{:entries [{:name "place", :namespace "demo.Board", :complexity 3, :coverage 75.0, :crap 3.1406}\n{:coverage nil :crap nil}]}');
assert.equal(crap.entries[0].crap, 3.1406);
assert.equal(crap.entries[1].coverage, null);
const dry = parseMetrics('{:candidates [{:left {:file "src/é.clj", :start-line 3, :end-line 13}}]}');
assert.equal(dry.candidates[0].left['start-line'], 3);
const mutation = parseMetrics(String.raw`{:outcomes {"[\"x\\y\",1]" :survived} :forms []}`);
assert.equal(mutation.outcomes['["x\\y",1]'], 'survived');
assert.equal(Object.getPrototypeOf(mutation.outcomes), null);
assert.equal(parseMetrics('{:__proto__ 0}').__proto__, 0);

for (const invalid of [
  '', '[]', '{} {}', '{:x}', '{:x [}', '{:x 1 :x 2}', '{:x 1 "x" 2}',
  '{:x "unterminated}', '{:x "\\q"}', '{:x #inst "2026"}', '{:x (eval)}',
  '{:x NaN}', '{:x 1.0.0}', '{:x ' + '['.repeat(32) + ']'.repeat(32) + '}',
  '{:x "' + 'é'.repeat(MAX_METRICS_BYTES / 2) + '"}',
  '{:entries [{:namespace "demo" :name :killed :complexity 1 :coverage 100 :crap 1}]}',
  '{:name :survived}', '{:nested {:outcomes {"a" :killed}}}',
]) assert.throws(() => parseMetrics(invalid), SyntaxError);
console.log('Metrics EDN reader passed');
