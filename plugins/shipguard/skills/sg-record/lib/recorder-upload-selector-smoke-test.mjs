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

function makeEl(tag, attrs = {}, parent = null, type = undefined) {
  const el = {
    tagName: tag.toUpperCase(),
    id: attrs.id || '',
    type: type !== undefined ? type : (attrs.type || (tag === 'input' ? 'text' : '')),
    children: [],
    parentElement: parent,
    getAttribute: k => (Object.hasOwn(attrs, k) ? attrs[k] : null),
  };
  if (parent) parent.children.push(el);
  return el;
}

function makeDom(buildFn) {
  const nodes = [];
  const track = el => { nodes.push(el); return el; };
  const html = makeEl('html');
  const body = track(makeEl('body', {}, html));
  const refs = buildFn({ body, track, el: (t, a, p, tp) => track(makeEl(t, a, p, tp)) });

  function matchSimple(el, part) {
    const idWithTag = /^([a-z]+)?#((?:\\.|[\w-])+)(?::nth-of-type\((\d+)\))?$/.exec(part);
    if (idWithTag) {
      if (idWithTag[1] && el.tagName.toLowerCase() !== idWithTag[1]) return false;
      const unescapedId = idWithTag[2].replace(/\\(.)/g, '$1');
      if (el.id !== unescapedId) return false;
      if (idWithTag[3]) {
        const sibs = el.parentElement.children.filter(c => c.tagName === el.tagName);
        if (sibs.indexOf(el) + 1 !== Number(idWithTag[3])) return false;
      }
      return true;
    }
    const attrM = /^([a-z]+)?\[(data-testid|name)="([^"]+)"\](?::nth-of-type\((\d+)\))?$/.exec(part);
    if (attrM) {
      if (attrM[1] && el.tagName.toLowerCase() !== attrM[1]) return false;
      if (el.getAttribute(attrM[2]) !== attrM[3]) return false;
      if (attrM[4]) {
        const sibs = el.parentElement.children.filter(c => c.tagName === el.tagName);
        if (sibs.indexOf(el) + 1 !== Number(attrM[4])) return false;
      }
      return true;
    }
    const m = /^([a-z]+)(?:\[type="([^"]+)"\])?(?::nth-of-type\((\d+)\))?$/.exec(part);
    if (!m) return false;
    if (el.tagName.toLowerCase() !== m[1]) return false;
    if (m[2] && el.getAttribute('type') !== m[2]) return false;
    if (m[3]) {
      if (!el.parentElement) return false;
      const sibs = el.parentElement.children.filter(c => c.tagName === el.tagName);
      if (sibs.indexOf(el) + 1 !== Number(m[3])) return false;
    }
    return true;
  }

  function querySelectorAll(selector) {
    // Reject unescaped ':' in an id selector to emulate Chromium SyntaxError.
    if (/#[\w-]*[^\\]:(?!nth-of-type)/.test(selector)) {
      throw new SyntaxError(`Invalid selector: ${selector}`);
    }
    const parts = selector.split(/\s*>\s*/);
    return nodes.filter(node => {
      let cur = node;
      for (let i = parts.length - 1; i >= 0; i--) {
        if (!cur || !matchSimple(cur, parts[i])) return false;
        cur = cur.parentElement;
      }
      return true;
    });
  }

  const ctx = vm.createContext({
    document: { querySelectorAll },
    CSS: { escape: s => String(s).replace(/([^\w-])/g, '\\$1') },
  });
  const cssSelector = vm.runInContext(`${cssSelectorSrc}\ncssSelector;`, ctx);
  return { cssSelector, querySelectorAll, ...refs };
}

// Case 1: two file inputs alone inside separate cards (no id/name/testid on inputs).
{
  const { cssSelector, querySelectorAll, inputA, inputB, bare1, bare2 } = makeDom(({ body, el }) => {
    const cardA = el('div', { id: 'rubrique-a' }, body);
    const inputA = el('input', { type: 'file' }, cardA);
    const cardB = el('div', { id: 'rubrique-b' }, body);
    const inputB = el('input', { type: 'file' }, cardB);
    const wrap1 = el('div', {}, body);
    const bare1 = el('input', { type: 'file' }, wrap1);
    const wrap2 = el('div', {}, body);
    const bare2 = el('input', { type: 'file' }, wrap2);
    return { inputA, inputB, bare1, bare2 };
  });
  const selA = cssSelector(inputA);
  const selB = cssSelector(inputB);
  assert.notEqual(selA, 'input');
  assert.notEqual(selA, selB);
  assert.deepEqual(querySelectorAll(selA), [inputA]);
  assert.deepEqual(querySelectorAll(selB), [inputB]);
  assert.equal(selA, '#rubrique-a > input[type="file"]');
  assert.equal(selB, '#rubrique-b > input[type="file"]');
  const selBare1 = cssSelector(bare1);
  const selBare2 = cssSelector(bare2);
  assert.notEqual(selBare1, selBare2);
  assert.deepEqual(querySelectorAll(selBare1), [bare1]);
  assert.deepEqual(querySelectorAll(selBare2), [bare2]);
}

// Case 2: duplicate name="document" under #a and #b.
{
  const { cssSelector, querySelectorAll, fileA, fileB } = makeDom(({ body, el }) => {
    const a = el('div', { id: 'a' }, body);
    const fileA = el('input', { type: 'file', name: 'document' }, a);
    const b = el('div', { id: 'b' }, body);
    const fileB = el('input', { type: 'file', name: 'document' }, b);
    return { fileA, fileB };
  });
  const selA = cssSelector(fileA);
  const selB = cssSelector(fileB);
  assert.deepEqual(querySelectorAll(selA), [fileA]);
  assert.deepEqual(querySelectorAll(selB), [fileB]);
}

// Case 3: duplicate data-testid="card" wrappers under #a and #b.
{
  const { cssSelector, querySelectorAll, fileA, fileB } = makeDom(({ body, el }) => {
    const a = el('div', { id: 'a' }, body);
    const cardA = el('div', { 'data-testid': 'card' }, a);
    const fileA = el('input', { type: 'file' }, cardA);
    const b = el('div', { id: 'b' }, body);
    const cardB = el('div', { 'data-testid': 'card' }, b);
    const fileB = el('input', { type: 'file' }, cardB);
    return { fileA, fileB };
  });
  const selA = cssSelector(fileA);
  const selB = cssSelector(fileB);
  assert.deepEqual(querySelectorAll(selA), [fileA]);
  assert.deepEqual(querySelectorAll(selB), [fileB]);
}

// Case 4: <input> without type attribute (DOM .type === "text") vs <input type="text">.
{
  const { cssSelector, querySelectorAll, inputA, inputB } = makeDom(({ body, el }) => {
    const a = el('div', { id: 'a' }, body);
    const inputA = el('input', {}, a, 'text');
    const b = el('div', { id: 'b' }, body);
    const inputB = el('input', { type: 'text' }, b, 'text');
    return { inputA, inputB };
  });
  const selA = cssSelector(inputA);
  const selB = cssSelector(inputB);
  assert.doesNotMatch(selA, /\[type="text"\]/, 'bare <input> must not emit [type="text"]');
  assert.deepEqual(querySelectorAll(selA), [inputA]);
  assert.deepEqual(querySelectorAll(selB), [inputB]);
}

// Case 5: single bare <input> alone (DOM .type === "text").
{
  const { cssSelector, querySelectorAll, sole } = makeDom(({ body, el }) => {
    const sole = el('input', {}, body, 'text');
    return { sole };
  });
  const sel = cssSelector(sole);
  assert.equal(sel, 'input');
  assert.deepEqual(querySelectorAll(sel), [sole]);
}

// Case 6: sibling <div> and <section> sharing data-testid="box".
{
  const { cssSelector, querySelectorAll, fileDiv, fileSec } = makeDom(({ body, el }) => {
    const d = el('div', { 'data-testid': 'box' }, body);
    const fileDiv = el('input', { type: 'file' }, d);
    const s = el('section', { 'data-testid': 'box' }, body);
    const fileSec = el('input', { type: 'file' }, s);
    return { fileDiv, fileSec };
  });
  const selDiv = cssSelector(fileDiv);
  const selSec = cssSelector(fileSec);
  assert.notEqual(selDiv, selSec);
  assert.deepEqual(querySelectorAll(selDiv), [fileDiv]);
  assert.deepEqual(querySelectorAll(selSec), [fileSec]);
}

// Case 7: ancestor id containing colon ("section:2") must be CSS-escaped.
{
  const { cssSelector, querySelectorAll, fileA, fileB } = makeDom(({ body, el }) => {
    const a = el('div', { id: 'section:1' }, body);
    const fileA = el('input', { type: 'file' }, a);
    const b = el('div', { id: 'section:2' }, body);
    const fileB = el('input', { type: 'file' }, b);
    return { fileA, fileB };
  });
  const selB = cssSelector(fileB);
  assert.match(selB, /#section\\:2/);
  assert.deepEqual(querySelectorAll(selB), [fileB]);
}

// Ensure empty/cancelled upload emits a visible comment instead of silently disappearing.
const yaml = actionsToYaml([{ type: 'upload', selector: '#rubrique-b > input[type="file"]', files: [] }], { name: 'empty-upload', baseUrl: 'http://example.test' });
assert.match(yaml, /Skipped empty or cancelled recorded upload/);

console.log('recorder upload selector smoke: ok');
