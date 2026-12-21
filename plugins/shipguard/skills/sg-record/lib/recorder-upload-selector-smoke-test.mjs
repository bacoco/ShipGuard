#!/usr/bin/env node
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { actionsToYaml } from './actions-to-yaml.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const toolbar = readFileSync(join(here, 'recorder-toolbar.js'), 'utf8');
const fnStart = toolbar.indexOf('  function cssSelector(el) {');
const fnEnd = toolbar.indexOf('\n  /* ── Debounced fills', fnStart);
assert.ok(fnStart !== -1 && fnEnd > fnStart, 'cssSelector not found in recorder-toolbar.js');
const cssSelectorSrc = toolbar.slice(fnStart, fnEnd);

function makeEl(tag, attrs = {}, parent = null, type = '') {
  const el = {
    tagName: tag.toUpperCase(),
    id: attrs.id || '',
    type,
    children: [],
    parentElement: parent,
    getAttribute: k => (Object.hasOwn(attrs, k) ? attrs[k] : null),
  };
  if (parent) parent.children.push(el);
  return el;
}

// Build minimal DOM with two file inputs alone inside separate cards (no id/name/testid on inputs).
const html = makeEl('html');
const body = makeEl('body', {}, html);
const cardA = makeEl('div', { id: 'rubrique-a' }, body);
const inputA = makeEl('input', {}, cardA, 'file');
const cardB = makeEl('div', { id: 'rubrique-b' }, body);
const inputB = makeEl('input', {}, cardB, 'file');

// Also two unlabelled wrapper divs with no ids at all.
const wrap1 = makeEl('div', {}, body);
const bare1 = makeEl('input', {}, wrap1, 'file');
const wrap2 = makeEl('div', {}, body);
const bare2 = makeEl('input', {}, wrap2, 'file');

const allNodes = [body, cardA, inputA, cardB, inputB, wrap1, bare1, wrap2, bare2];

function matchSimple(el, part) {
  const idM = /^#([\w-]+)$/.exec(part);
  if (idM) return el.id === idM[1];
  const m = /^([a-z]+)(?:\[type="([^"]+)"\])?(?::nth-of-type\((\d+)\))?$/.exec(part);
  if (!m) return false;
  if (el.tagName.toLowerCase() !== m[1]) return false;
  if (m[2] && el.type !== m[2]) return false;
  if (m[3]) {
    if (!el.parentElement) return false;
    const sibs = el.parentElement.children.filter(c => c.tagName === el.tagName);
    if (sibs.indexOf(el) + 1 !== Number(m[3])) return false;
  }
  return true;
}

function querySelectorAll(selector) {
  const parts = selector.split(/\s*>\s*/);
  return allNodes.filter(node => {
    let cur = node;
    for (let i = parts.length - 1; i >= 0; i--) {
      if (!cur || !matchSimple(cur, parts[i])) return false;
      cur = cur.parentElement;
    }
    return true;
  });
}

const ctx = vm.createContext({ document: { querySelectorAll } });
const cssSelector = vm.runInContext(`${cssSelectorSrc}\ncssSelector;`, ctx);

const selA = cssSelector(inputA);
const selB = cssSelector(inputB);
assert.notEqual(selA, 'input', 'inputA must not collapse to bare "input"');
assert.notEqual(selA, selB, 'inputs in separate cards must produce distinct selectors');
assert.deepEqual(querySelectorAll(selA), [inputA]);
assert.deepEqual(querySelectorAll(selB), [inputB]);
assert.equal(selA, '#rubrique-a > input[type="file"]');
assert.equal(selB, '#rubrique-b > input[type="file"]');

const selBare1 = cssSelector(bare1);
const selBare2 = cssSelector(bare2);
assert.notEqual(selBare1, selBare2);
assert.deepEqual(querySelectorAll(selBare1), [bare1]);
assert.deepEqual(querySelectorAll(selBare2), [bare2]);

// Ensure empty/cancelled upload emits a visible comment instead of silently disappearing.
const yaml = actionsToYaml([{ type: 'upload', selector: selB, files: [] }], { name: 'empty-upload', baseUrl: 'http://example.test' });
assert.match(yaml, /Skipped empty or cancelled recorded upload/);

console.log('recorder upload selector smoke: ok');
