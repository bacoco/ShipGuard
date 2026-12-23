import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

const cases = [
  ['a.py', '#!/usr/bin/env python3\n# -*- coding: utf-8 -*-\nx = f()  # type: ignore\ny = 1  # why\n', ['execution', 'execution', 'execution', undefined]],
  ['b.py', '# Copyright 2026 Demo\n# SPDX-License-Identifier: MIT\nx = 1\n', ['license', 'license']],
  ['a.js', '/*!\n * Demo v1\n */\n// @ts-check\nf(/* webpackChunkName: "a" */ 1); // explains the licence\n', ['license', 'execution', 'execution', 'license']],
  ['b.js', '/**\n * Demo\n * Released under the MIT License\n */\nf(); // coding: later\n', ['license', undefined]],
  ['a.sh', '#!/bin/sh\n# shellcheck disable=SC2086\nls # why\n', ['execution', 'execution', undefined]],
  ['a.sql', 'SELECT /*+ INDEX(t) */ 1 /*!40101 , 2 */; -- why\n', ['execution', 'execution', undefined]],
  ['c.py', 'db.execute("SELECT /*+ INDEX(t) */ 1 -- why")\n', ['execution', undefined]],
  ['Dockerfile', '# syntax=docker/dockerfile:1\n# why\nFROM demo\n', ['execution', undefined]],
  ['a.html', '<!--[if IE]><p>a</p><![endif]-->\n<!-- why -->\n', ['execution', undefined]],
  ['a.swift', '// swift-tools-version: 6.0\n// why\n', ['execution', undefined]],
];
const temp = mkdtempSync(join(tmpdir(), 'pdd-needed-smoke-'));
try {
  const paths = cases.map(([name, text]) => {
    writeFileSync(join(temp, name), text);
    return join(temp, name);
  });
  const run = spawnSync(process.execPath, [join(import.meta.dirname, 'analyze.mjs'), ...paths], { encoding: 'utf8' });
  assert.ok(run.stdout, run.stderr);
  JSON.parse(run.stdout).files.forEach((file, index) => {
    assert.deepEqual(file.findings.map(item => item.needed), cases[index][2], cases[index][0]);
    assert.notEqual(file.status, 'clean', 'a directive or a notice stays a finding');
  });
  console.log(`pdd-analyzers needed smoke: passed (${cases.length} files, directives and license notices are named, never exempt)`);
} finally {
  rmSync(temp, { recursive: true, force: true });
}
