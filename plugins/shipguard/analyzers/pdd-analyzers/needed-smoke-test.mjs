import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

const x = 'execution', n = 'license', no = undefined;
const cases = [
  ['a.py', '#!/usr/bin/env python3\n# -*- coding: utf-8 -*-\nx = f()  # type: ignore\ny = 1  # why\nz = 2  # why # noqa: E501\nv = []  # type: list[int]\nw = 3  # nosec\n', [x, x, x, no, x, x, x]],
  ['b.py', '# Copyright 2026 Demo\n# SPDX-License-Identifier: MIT\nx = 1\n', [n, n]],
  ['d.py', '"""Copyright 2026 Demo. Licensed under MIT."""\nx = 1  # Decoding: read the header first\ny = 2  # avoid hard-coding: use a constant\nz = 3  # type: the kind of thing\n# global state is kept here\n', [n, no, no, no, no]],
  ['e.py', '"""Usage: demo"""\nprint(__doc__)\n', [x, no]],
  ['f.py', '"""Reads the file."""\n# /// script\n# dependencies = ["demo"]\n#\n# ///\n# why\nx = 1\n', [no, x, x, x, x, no]],
  ['a.js', '/*!\n * Demo v1\n */\n// @ts-check\nf(/* webpackChunkName: "a" */ 1); // explains the licence\n', [n, x, x, no]],
  ['b.js', '/**\n * Demo\n * Released under the MIT License\n */\nf(); // coding: later\n/*! media */\n// Global options\n', [n, no, no, no]],
  ['c.js', '// (c) Demo 2026\n//\n// Permission is hereby granted, free of charge\n// of this software\n\n// check the license key\nf(); // All rights reserved.\n/* globals a, b */\n// @flow\n/**\n * @jest-environment jsdom\n */\n// tslint:disable\n// deno-lint-ignore no-explicit-any\n', [n, n, n, n, no, n, x, x, x, x, x]],
  ['a.sh', '#!/bin/sh\n# shellcheck disable=SC2086\nls # why\n#SBATCH --time=1\n', [x, x, no, x]],
  ['a.yaml', '#cloud-config\na: 1 # type: LoadBalancer\n# renovate: datasource=docker\n', [x, no, x]],
  ['a.sql', 'SELECT /*+ INDEX(t) */ 1 /*!40101 , 2 */; -- why\n-- +goose Up\n-- name: Users :many\n-- name: the user\n', [x, x, no, x, x, no]],
  ['c.py', 'db.execute("SELECT /*+ INDEX(t) */ 1 -- why")\n', [x, no]],
  ['Dockerfile', '# syntax=docker/dockerfile:1\n# why\nFROM demo\n# hadolint ignore=DL3008\nRUN ls\n', [x, no, x]],
  ['a.html', '<!--[if IE]><p>a</p><![endif]-->\n<!-- why -->\n<!--#include file="a" -->\n<!--#region a-->\n<!-- ko if: a -->\n<script>f(); // eslint-disable-line\n</script>\n', [x, no, x, no, x, x]],
  ['a.css', '/* stylelint-disable */\n/* why */\n/* rtl:ignore */\n', [x, no, x]],
  ['a.toml', '#:schema a.json\n# why\n', [x, no]],
  ['a.swift', '// swift-tools-version: 6.0\n// why\n// swiftformat:disable all\nlet a = "😀" // swiftlint:disable:this b\n', [x, no, x, x]],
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
