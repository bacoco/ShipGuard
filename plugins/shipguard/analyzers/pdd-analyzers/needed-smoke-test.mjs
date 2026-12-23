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
  ['e.py', '"""Usage: demo"""\nprint(__doc__)\ndef f():\n    """Runs."""\n', [x, no, no]],
  ['f.py', '"""Reads the file."""\n# /// script\n# dependencies = ["demo"]\n#\n# ///\n# why\nx = 1\n', [no, x, x, x, x, no]],
  ['a.js', '/*!\n * Demo v1\n */\n// @ts-check\nf(/* webpackChunkName: "a" */ 1); // explains the licence\n', [n, x, x, no]],
  ['b.js', '/**\n * Demo\n * Released under the MIT License\n */\nf(); // coding: later\n/*! media */\n// Global options\n', [n, no, no, no]],
  ['c.js', '// (c) Demo 2026\n//\n// Permission is hereby granted, free of charge\n// of this software\n\n// check the license key\nf(); // All rights reserved.\n/* globals a, b */\n// @flow\n/**\n * @jest-environment jsdom\n */\n// tslint:disable\n// deno-lint-ignore no-explicit-any\n', [n, n, n, n, no, n, x, x, x, x, x]],
  ['a.sh', '#!/bin/sh\n# shellcheck disable=SC2086\nls # why\n#SBATCH --time=1\n', [x, x, no, x]],
  ['a.yaml', '#cloud-config\na: 1 # type: LoadBalancer\n# renovate: datasource=docker\n', [x, no, x]],
  ['a.sql', 'SELECT /*+ INDEX(t) */ 1 /*!40101 , 2 */; -- why\n-- +goose Up\n-- name: Users :many\n-- name: the user\n', [x, x, no, x, x, no]],
  ['c.py', 'db.execute("SELECT /*+ INDEX(t) */ 1 -- why")\n', [x, no]],
  ['Dockerfile', '# syntax=docker/dockerfile:1\n# escape=\\\n# check=skip=all\n# why\nFROM demo\n# hadolint ignore=DL3008\n# hadolint global ignore=DL3008\nRUN ls\n', [x, x, x, no, x, x]],
  ['a.html', '<!--[if IE]><p>a</p><![endif]-->\n<!-- why -->\n<!--#include file="a" -->\n<!--#region a-->\n<!-- ko if: a -->\n<script>f(); // eslint-disable-line\n</script>\n', [x, no, x, no, x, x]],
  ['a.css', '/* stylelint-disable */\n/* why */\n/* rtl:ignore */\n', [x, no, x]],
  ['a.toml', '#:schema a.json\n# why\n', [x, no]],
  ['a.swift', '// swift-tools-version: 6.0\n// why\n// swiftformat:disable all\nlet a = "😀" // swiftlint:disable:this b\n', [x, no, x, x]],
  ['g.py', 'x = 1  # Copyright 2026 Demo\ny = 2  # why\n  # coding: utf-8\n', [n, no, no]],
  ['k.py', '# why\rx = 1\r# why\r', [no, no]],
  ['j.py', 'x = 1  # coding: later\n', [no]],
  ['h.py', 'x = 1\n# coding: utf-8\n', [no]],
  ['i.py', 'def f():\n    """# noqa"""\n    # Copyright 2026 Demo\n# why\n', [no, n, no]],
  ['steps.yml', 'on: push\njobs:\n  a:\n    runs-on: ubuntu-24.04\n    steps:\n      - run: |\n          # shellcheck disable=SC2086\n          echo $A # why\n          python3 - <<\'PY\'\n          print(1) # noqa: T201\n          PY\n      - run: echo # yamllint disable-line\n      - run: |\n          echo 1 # yamllint disable-line\n', [x, no, x, x, no]],
  ['inside.py', 'import subprocess\nsubprocess.run(["node", "-e", """\nf(); // eslint-disable-line\n"""])\nsubprocess.run(["bash", "-c", "ls # noqa"])\nexec("import a # noqa")\n', [x, no, x]],
  ['cookie.yml', 'on: push\njobs:\n  a:\n    runs-on: ubuntu-24.04\n    steps:\n      - shell: python\n        run: |\n          # coding: latin-1\n          print("é") # noqa\n          print(1) # why\n', [x, x, no]],
  ['cookie.sh', 'python3 - <<\'PY\'\n# coding: latin-1\nprint(1) # why\nPY\n', [x, no]],
  ['parts.py', 'exec("print(2) # no" + "qa: T201")\nexec("""# coding: latin-1\nprint(3) # why""")\nexec("print(4) # Copy" "right 2026 Demo")\nexec("x = 1 # no" "qa (c) 2026 Demo Company")\ntext = "ls # shellcheck disable=SC2086"\nos.system(text)\nexec(text)\n', [x, no, no, n, x, x]],
  ['inside.html', '<style>/* stylelint-disable */</style>\n<script>\n// eslint-disable-next-line\nf();\n</script>\n', [x, x]],
];
const alone = {
  license: {
    js: ['// Copyrighted by Demo', '// © Demo', '// (c) 2026', '// (c) Demo and others, 2026', '/** @preserve demo */', '// Permission is hereby granted', '// This file is in the public domain', '// Released under a free license', '// Licensed under the terms of Demo', '// MIT License', '// license: demo', '// See LICENSE for details', '/*! demo 1.2 https://demo.test */'],
  },
  execution: {
    js: ['// eslint-disable-next-line', '/* eslint a: 0 */', '/* global a */', '/* global a: writable */', '/* jshint esversion: 6 */', '/* exported a */', '// deno-fmt-ignore', '/* istanbul ignore next */', '/* c8 ignore next */', '// @ts-expect-error', '/// <reference types="a" />', '/** @jsx h */', '// @vitest-environment node', '/* @vite-ignore */', '/* @__PURE__ */', '//# sourceMappingURL=a.map', '// prettier-ignore', '// biome-ignore lint: a', '// dprint-ignore', '// cspell:disable', '// codespell:ignore', '/* jslint browser: true */', '// oxlint-disable-line', '// @noflow', '/** @jest-environment-options {} */', '// @ts-nocheck', '/* global a: false */', '/* global a: readonly */', '/* global a: true */', '/* global a: off */','// nosemgrep'],
    py: ['# fmt: off', '# yapf: disable', '# mypy: strict', '# ruff: noqa', '# flake8: noqa', '# isort: skip_file', '# pyright: basic', '# cython: boundscheck=False', '# pragma: no cover', '# why # noqa', '# noqa - why', '# nosec B101', '# pylint: disable=a', '# type: (int) -> str', '# type: ignore[a]', '# pytype: disable=a', '# distutils: language=c'],
    sh: ['# shellcheck source=a', '#PBS -N a', '#BSUB -n 1'],
    yaml: ['# yaml-language-server: $schema=a', '# yamllint disable', '# checkov:skip=A', '# zizmor: ignore[a]', '# yamllint enable', '# trivy:ignore:A', '# tfsec:ignore:a'],
    sql: ['--liquibase formatted sql', '--changeset demo:1', '-- migrate:up', '-- +migrate Down', '-- +micrate Up', '-- migrate:down','-- sqlfluff:dialect:ansi', '/*M!100100 a */'],
    css: ['/* autoprefixer: off */', '/* csslint ignore:start */', '/*# sourceMappingURL=a.map */', '/* @noflip */', '/* @flip */', '/* csslint allow: a */', '/* postcss-bem-linter: define A */', '/* purgecss start ignore */'],
    rs: ['// @generated', '// cbindgen:ignore'],
    swift: ['// swift-format-ignore', '// sourcery: a'],
    html: ['<!-- prettier-ignore -->', '<!-- /ko -->', '<!--[if mso]>a<![endif]-->', '<!--#echo var="A" -->', '<!--#exec cgi="a" -->', '<!--#if expr="a" -->', '<!--#elif expr="a" -->', '<!--#else -->', '<!--#endif -->', '<!--#config timefmt="a" -->', '<!--#set var="a" -->', '<!--#flastmod file="a" -->', '<!--#fsize file="a" -->', '<!--#printenv -->', '<!-- htmlhint tagname-lowercase:false -->', '<!-- eslint-disable -->', '<!-- deno-fmt-ignore -->'],
  },
  undefined: {
    js: ['// the global state', '// @param a', '// flow of the data', '// a copy, right here', '// (c) see below', '// available later', '/*! demo */', '// under the hood', '// eslint is run in CI', '/* global state: kept here */', '// only available under Linux', '// the lock is released under load', '// (c) wait up to 3000 ms'],
    py: ['# type: the kind', '# format: off', '# no QA here', '# noqa is not used here', '# nosec does not apply'],
    sh: ['# the shellcheck tool', '# shellcheck is not installed here'],
    yaml: ['# type: ignored', '# cloud-config', '# yamllint is not used'],
    sql: ['-- name: the user', '-- goose up', '-- migrate the data'],
    css: ['/* style */', '/* the rtl case */'],
    html: ['<!-- if IE -->', '<!-- kosher -->'],
  },
};
for (const [use, files] of Object.entries(alone)) {
  for (const [extension, notes] of Object.entries(files)) cases.push([`${use}.${extension}`, `\n\n\n${notes.join('\n\n')}\n`, notes.map(() => (use === 'undefined' ? no : use))]);
}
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
