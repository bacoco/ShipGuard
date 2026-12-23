import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import {
  BLIND_CODE_CONTENT_PATHS,
  FORBIDDEN_BLIND_KEYS,
  SCHEMA_VERSION,
  buildAgentInputBundle,
  compareAssiette,
  createSnapshot,
  detectLeak,
  evaluateReviewState,
  sealAnalysis,
  sha256Hex,
  snapshotFromWorktree,
  verifySpecialistOutput,
} from './contract.mjs';

function parseArgs(argv) {
  const positionals = [];
  const flags = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token.startsWith('--')) {
      const eqIndex = token.indexOf('=');
      if (eqIndex !== -1) {
        flags[token.slice(2, eqIndex)] = token.slice(eqIndex + 1);
      } else {
        const key = token.slice(2);
        const next = argv[i + 1];
        if (next !== undefined && !next.startsWith('--')) {
          flags[key] = next;
          i += 1;
        } else {
          flags[key] = 'true';
        }
      }
    } else {
      positionals.push(token);
    }
  }
  return { command: positionals[0] ?? '', args: positionals.slice(1), flags };
}

function parseOptionalBooleanFlag(value, flagName) {
  if (value === undefined) return undefined;
  if (value === 'true') return true;
  if (value === 'false') return false;
  throw new TypeError(`invalid_boolean_flag:${flagName}`);
}

function readJsonFile(pathValue) {
  return JSON.parse(readFileSync(resolve(pathValue), 'utf8'));
}

function writeJsonOut(data, outPath) {
  const serialized = `${JSON.stringify(data, null, 2)}\n`;
  if (outPath) {
    const resolved = resolve(outPath);
    mkdirSync(dirname(resolved), { recursive: true });
    writeFileSync(resolved, serialized, 'utf8');
  }
  process.stdout.write(serialized);
}

function loadSentinels(sentinelsPath) {
  if (!sentinelsPath) return [];
  const parsed = readJsonFile(sentinelsPath);
  if (Array.isArray(parsed)) return parsed;
  if (Array.isArray(parsed.sentinels)) return parsed.sentinels;
  throw new Error('sentinels_file_invalid');
}

function mergeSentinels(flagSentinels, stateSentinels) {
  const merged = new Set();
  for (const source of [flagSentinels, stateSentinels]) {
    if (!Array.isArray(source)) continue;
    for (const item of source) {
      if (typeof item === 'string' && item.length > 0) {
        merged.add(item);
      }
    }
  }
  return [...merged];
}

function resolveExpectedRuleFlag(flags) {
  const expected = flags['expected-rule-sha256'];
  const alias = flags['rule-sha256'];
  if (expected !== undefined && alias !== undefined && expected !== alias) {
    throw new TypeError('conflicting_rule_sha256_flags');
  }
  return expected ?? alias;
}

function collectGateTargetFiles(snapshot, repoPath) {
  const paths = new Set();
  const effective = Array.isArray(snapshot?.effective_changes) ? snapshot.effective_changes : [];
  if (effective.length > 0) {
    for (const change of effective) {
      if (change?.status !== 'D' && typeof change?.path === 'string' && change.path.length > 0) {
        paths.add(change.path);
      }
    }
  } else {
    for (const file of (Array.isArray(snapshot?.files) ? snapshot.files : [])) {
      if (file?.change_kind !== 'deleted' && typeof file?.path === 'string' && file.path.length > 0) {
        paths.add(file.path);
      }
    }
  }
  return [...paths].sort().map((relPath) => resolve(repoPath, relPath));
}

function runGateCli(gateCliPath, repoPath, targetFiles, expectedRuleSha256) {
  if (!existsSync(gateCliPath)) {
    return null;
  }
  const args = [gateCliPath];
  if (expectedRuleSha256) {
    args.push('--rule-sha256', expectedRuleSha256);
  }
  args.push(...targetFiles);
  const run = spawnSync(process.execPath, args, {
    cwd: repoPath,
    env: Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.toUpperCase().startsWith('NODE_'))),
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    timeout: 120000,
  });
  if (!run.stdout) {
    return null;
  }
  try {
    return JSON.parse(run.stdout);
  } catch {
    return null;
  }
}

function fail(code, errorCode) {
  process.stdout.write(`${JSON.stringify({
    schema_version: SCHEMA_VERSION,
    ok: false,
    error: errorCode,
  }, null, 2)}\n`);
  process.exitCode = code;
}

async function main() {
  const { command, flags } = parseArgs(process.argv.slice(2));

  try {
    if (command === 'snapshot') {
      if (flags.input) {
        const input = readJsonFile(flags.input);
        const snap = createSnapshot(input);
        writeJsonOut(snap, flags.out);
        return;
      }
      if (!flags.repo) {
        fail(3, 'missing_repo_or_input');
        return;
      }
      const meta = flags.meta ? readJsonFile(flags.meta) : {};
      const decisions = flags.decisions ? readJsonFile(flags.decisions) : (meta.decisions ?? []);
      const rules = flags.rules ? readJsonFile(flags.rules) : (meta.rules ?? {});
      const snap = snapshotFromWorktree({
        ...meta,
        repoPath: flags.repo,
        baseRef: flags.base ?? 'HEAD',
        decisions,
        rules,
      });
      const expectedRuleSha256 = resolveExpectedRuleFlag(flags);
      if (expectedRuleSha256 && snap.tool_binding.rule_sha256 !== expectedRuleSha256) {
        writeJsonOut({ schema_version: SCHEMA_VERSION, ok: false, error: 'unexpected_rule_sha256' }, flags.out);
        process.exitCode = 1;
        return;
      }
      writeJsonOut(snap, flags.out);
      return;
    }

    if (command === 'bundle') {
      if (!flags.snapshot || !flags.role) {
        fail(3, 'missing_required_flag');
        return;
      }
      const snapshot = readJsonFile(flags.snapshot);
      const sentinels = loadSentinels(flags.sentinels);
      const seal = flags.seal ? readJsonFile(flags.seal) : undefined;
      const sealedSpecialists = flags.specialists ? readJsonFile(flags.specialists) : undefined;
      const codeExcerpt = flags['code-excerpt'] ? readJsonFile(flags['code-excerpt']) : undefined;
      const author = flags.author ? readJsonFile(flags.author) : undefined;
      const expectedCycle = flags.cycle !== undefined ? Number(flags.cycle) : undefined;
      if (flags.cycle !== undefined && (!Number.isInteger(expectedCycle) || expectedCycle < 0)) {
        fail(3, 'invalid_cycle_flag');
        return;
      }
      const allowTrial = parseOptionalBooleanFlag(flags['allow-trial'], 'allow-trial') ?? false;
      const result = buildAgentInputBundle(snapshot, {
        target: flags.role,
        seal,
        sealed_specialists: Array.isArray(sealedSpecialists) ? sealedSpecialists : undefined,
        entry_id: flags['entry-id'],
        code_excerpt: codeExcerpt,
        author,
        sentinels,
        expected_cycle: expectedCycle,
        allow_trial: allowTrial,
      });
      if (!result.ok) {
        writeJsonOut({ schema_version: SCHEMA_VERSION, ok: false, errors: result.errors }, flags.out);
        process.exitCode = 1;
        return;
      }
      writeJsonOut({ schema_version: SCHEMA_VERSION, ok: true, bundle: result.bundle }, flags.out);
      return;
    }

    if (command === 'seal') {
      if (!flags.snapshot || !flags.role || !flags.input || !flags.identity || !flags.session || !flags.origin) {
        fail(3, 'missing_required_flag');
        return;
      }
      const snapshot = readJsonFile(flags.snapshot);
      const content = readJsonFile(flags.input);
      const cycleValue = flags.cycle === undefined ? 0 : Number(flags.cycle);
      const seal = sealAnalysis(snapshot, {
        role: flags.role,
        phase: flags.phase,
        identity_id: flags.identity,
        session_id: flags.session,
        model_family: flags['model-family'],
        verdict_origin: flags.origin,
        sealed_at: flags['sealed-at'],
        revision: flags.revision,
        cycle: cycleValue,
        content,
      });
      writeJsonOut(seal, flags.out);
      return;
    }

    if (command === 'check-leak') {
      if (!flags.bundle) {
        fail(3, 'missing_bundle');
        return;
      }
      const rawPayload = readJsonFile(flags.bundle);
      const payload = rawPayload?.ok === true && rawPayload?.bundle && typeof rawPayload.bundle === 'object'
        ? rawPayload.bundle
        : rawPayload;
      const sentinels = mergeSentinels(loadSentinels(flags.sentinels), payload?.sentinels);
      const role = flags.role ?? payload?.role ?? payload?.target ?? '';
      if (role === 'specialist-3') {
        const check = verifySpecialistOutput('specialist-3', payload, { sentinels });
        writeJsonOut({ schema_version: SCHEMA_VERSION, ...check }, flags.out);
        process.exitCode = check.ok ? 0 : 1;
        return;
      }
      const forbidBlind = flags.mode === 'blind' || role === 'agent-b-blind' || role === 'specialist-1' || role === 'specialist-4';
      const check = detectLeak(payload, {
        sentinels,
        forbiddenKeys: forbidBlind ? FORBIDDEN_BLIND_KEYS : new Set(),
        forbidIssuePrLinks: forbidBlind,
        opaqueContentPaths: forbidBlind ? BLIND_CODE_CONTENT_PATHS : new Set(),
      });
      writeJsonOut({ schema_version: SCHEMA_VERSION, ...check }, flags.out);
      process.exitCode = check.ok ? 0 : 1;
      return;
    }

    if (command === 'compare-assiette') {
      if (!flags.before || !flags.after) {
        fail(3, 'missing_required_flag');
        return;
      }
      const before = readJsonFile(flags.before);
      const after = readJsonFile(flags.after);
      const result = compareAssiette(before, after);
      writeJsonOut({ schema_version: SCHEMA_VERSION, ok: !result.invalidates_verdicts, ...result }, flags.out);
      process.exitCode = result.invalidates_verdicts ? 1 : 0;
      return;
    }

    if (command === 'verify') {
      if (!flags.state) {
        fail(3, 'missing_state');
        return;
      }
      if (!flags.repo) {
        writeJsonOut({
          schema_version: SCHEMA_VERSION,
          status: 'blocked',
          approved: false,
          real_approval: false,
          blocked: true,
          errors: [{ code: 'missing_live_repo', field: '--repo' }],
        }, flags.out);
        process.exitCode = 1;
        return;
      }
      const requireDistinctModelFamilies = parseOptionalBooleanFlag(flags['require-distinct-families'], 'require-distinct-families');
      const runGateFlag = parseOptionalBooleanFlag(flags['run-gate'], 'run-gate') ?? false;
      const expectedRuleSha256 = resolveExpectedRuleFlag(flags);
      const state = readJsonFile(flags.state);
      const sentinels = mergeSentinels(loadSentinels(flags.sentinels), state?.sentinels);
      const baseRef = flags.base ?? state.snapshot?.base_sha ?? 'HEAD';
      const liveMeta = flags['live-meta'] ? readJsonFile(flags['live-meta']) : {};
      const gateResultArg = flags['gate-result'] ? readJsonFile(flags['gate-result']) : undefined;
      const hasProp = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);
      const suppliedGateResult = gateResultArg !== undefined || hasProp(liveMeta, 'gate_result');
      const runGate = runGateFlag || Boolean(flags['gate-cli']);
      if (runGate && suppliedGateResult) {
        fail(3, 'conflicting_gate_inputs');
        return;
      }
      let effectiveGateResult = gateResultArg !== undefined
        ? gateResultArg
        : (hasProp(liveMeta, 'gate_result') ? liveMeta.gate_result : (state.gate_result ?? state.snapshot?.gate_result ?? null));
      state.current_snapshot = snapshotFromWorktree({
        repoPath: flags.repo,
        baseRef,
        decisions: hasProp(liveMeta, 'decisions') ? liveMeta.decisions : (state.snapshot?.decisions ?? []),
        rules: hasProp(liveMeta, 'rules') ? liveMeta.rules : (state.snapshot?.rules ?? {}),
        tool_binding: hasProp(liveMeta, 'tool_binding') ? liveMeta.tool_binding : (state.snapshot?.tool_binding ?? {}),
        write_tracking: hasProp(liveMeta, 'write_tracking') ? liveMeta.write_tracking : state.snapshot?.write_tracking,
        gate_result: effectiveGateResult,
        author: hasProp(liveMeta, 'author') ? liveMeta.author : (state.snapshot?.author ?? state.author ?? null),
        problem_statement: hasProp(liveMeta, 'problem_statement') ? liveMeta.problem_statement : (state.snapshot?.problem_statement ?? ''),
        old_code_entries: hasProp(liveMeta, 'old_code_entries') ? liveMeta.old_code_entries : (state.snapshot?.old_code_entries ?? []),
        new_code_entries: hasProp(liveMeta, 'new_code_entries') ? liveMeta.new_code_entries : (state.snapshot?.new_code_entries ?? []),
        parameters: hasProp(liveMeta, 'parameters') ? liveMeta.parameters : (state.snapshot?.parameters ?? []),
        resources: hasProp(liveMeta, 'resources') ? liveMeta.resources : (state.snapshot?.resources ?? []),
        withheld_from_blind: hasProp(liveMeta, 'withheld_from_blind') ? liveMeta.withheld_from_blind : (state.snapshot?.withheld_from_blind ?? []),
        tests: hasProp(liveMeta, 'tests') ? liveMeta.tests : (state.snapshot?.tests ?? []),
        contracts: hasProp(liveMeta, 'contracts') ? liveMeta.contracts : (state.snapshot?.contracts ?? []),
        dependencies: hasProp(liveMeta, 'dependencies') ? liveMeta.dependencies : (state.snapshot?.dependencies ?? []),
        manifest: hasProp(liveMeta, 'manifest') ? liveMeta.manifest : (state.snapshot?.manifest ?? {}),
        consumer_proofs: hasProp(liveMeta, 'consumer_proofs') ? liveMeta.consumer_proofs : (state.snapshot?.consumer_proofs ?? []),
        author_egm_inventory: hasProp(liveMeta, 'author_egm_inventory') ? liveMeta.author_egm_inventory : (state.snapshot?.author_egm_inventory ?? null),
        issue_pr_context: hasProp(liveMeta, 'issue_pr_context') ? liveMeta.issue_pr_context : (state.snapshot?.issue_pr_context ?? null),
        generated: hasProp(liveMeta, 'generated') ? liveMeta.generated : (state.snapshot?.repo_state?.generated ?? []),
      });
      const targetFiles = collectGateTargetFiles(state.current_snapshot, resolve(flags.repo));
      const bundledGatePath = resolve(import.meta.dirname, '../cli/zero-comment-gate.mjs');
      const gateRun = { ran_by_verify: false, files: targetFiles.length, gate_cli: null, gate_cli_sha256: null, bundled_gate: false };
      if (runGate) {
        const gateCliPath = resolve(flags['gate-cli'] ?? bundledGatePath);
        const liveReport = targetFiles.length === 0 ? null : runGateCli(gateCliPath, resolve(flags.repo), targetFiles, expectedRuleSha256 ?? state.snapshot?.tool_binding?.rule_sha256);
        gateRun.ran_by_verify = targetFiles.length > 0;
        gateRun.gate_cli = gateCliPath;
        gateRun.gate_cli_sha256 = existsSync(gateCliPath) ? sha256Hex(readFileSync(gateCliPath)) : null;
        effectiveGateResult = liveReport;
        state.current_snapshot = snapshotFromWorktree({
          repoPath: flags.repo,
          baseRef,
          decisions: hasProp(liveMeta, 'decisions') ? liveMeta.decisions : (state.snapshot?.decisions ?? []),
          rules: hasProp(liveMeta, 'rules') ? liveMeta.rules : (state.snapshot?.rules ?? {}),
          tool_binding: hasProp(liveMeta, 'tool_binding') ? liveMeta.tool_binding : (state.snapshot?.tool_binding ?? {}),
          write_tracking: hasProp(liveMeta, 'write_tracking') ? liveMeta.write_tracking : state.snapshot?.write_tracking,
          gate_result: effectiveGateResult,
          author: hasProp(liveMeta, 'author') ? liveMeta.author : (state.snapshot?.author ?? state.author ?? null),
          problem_statement: hasProp(liveMeta, 'problem_statement') ? liveMeta.problem_statement : (state.snapshot?.problem_statement ?? ''),
          old_code_entries: hasProp(liveMeta, 'old_code_entries') ? liveMeta.old_code_entries : (state.snapshot?.old_code_entries ?? []),
          new_code_entries: hasProp(liveMeta, 'new_code_entries') ? liveMeta.new_code_entries : (state.snapshot?.new_code_entries ?? []),
          parameters: hasProp(liveMeta, 'parameters') ? liveMeta.parameters : (state.snapshot?.parameters ?? []),
          resources: hasProp(liveMeta, 'resources') ? liveMeta.resources : (state.snapshot?.resources ?? []),
          withheld_from_blind: hasProp(liveMeta, 'withheld_from_blind') ? liveMeta.withheld_from_blind : (state.snapshot?.withheld_from_blind ?? []),
          tests: hasProp(liveMeta, 'tests') ? liveMeta.tests : (state.snapshot?.tests ?? []),
          contracts: hasProp(liveMeta, 'contracts') ? liveMeta.contracts : (state.snapshot?.contracts ?? []),
          dependencies: hasProp(liveMeta, 'dependencies') ? liveMeta.dependencies : (state.snapshot?.dependencies ?? []),
          manifest: hasProp(liveMeta, 'manifest') ? liveMeta.manifest : (state.snapshot?.manifest ?? {}),
          consumer_proofs: hasProp(liveMeta, 'consumer_proofs') ? liveMeta.consumer_proofs : (state.snapshot?.consumer_proofs ?? []),
          author_egm_inventory: hasProp(liveMeta, 'author_egm_inventory') ? liveMeta.author_egm_inventory : (state.snapshot?.author_egm_inventory ?? null),
          issue_pr_context: hasProp(liveMeta, 'issue_pr_context') ? liveMeta.issue_pr_context : (state.snapshot?.issue_pr_context ?? null),
          generated: hasProp(liveMeta, 'generated') ? liveMeta.generated : (state.snapshot?.repo_state?.generated ?? []),
        });
      }
      if (gateRun.ran_by_verify && existsSync(bundledGatePath)) {
        const { shippedAnalyzers } = await import('../cli/zero-comment-gate.mjs');
        const bundledAnalyzersPath = shippedAnalyzers();
        const reportedAnalyzers = effectiveGateResult?.analyzers?.path;
        gateRun.bundled_gate = gateRun.gate_cli_sha256 === sha256Hex(readFileSync(bundledGatePath))
          && typeof reportedAnalyzers === 'string'
          && existsSync(reportedAnalyzers)
          && ['.', 'package.json', 'analyze.mjs'].map((name) => resolve(bundledAnalyzersPath, name)).every((path) => existsSync(path) && realpathSync(path) === path)
          && realpathSync(reportedAnalyzers) === bundledAnalyzersPath;
      }
      state.gate_result = effectiveGateResult;
      const evaluation = evaluateReviewState(state, {
        sentinels,
        requireDistinctModelFamilies,
        expectedRuleSha256,
        repoPath: flags.repo,
      });
      evaluation.gate_run = gateRun;
      if (targetFiles.length > 0 && !gateRun.ran_by_verify) {
        evaluation.errors = [...(Array.isArray(evaluation.errors) ? evaluation.errors : []), { code: 'gate_not_run_by_verify', field: '--run-gate' }];
        if (evaluation.approved) evaluation.status = 'blocked';
        evaluation.approved = false;
        evaluation.real_approval = false;
        evaluation.blocked = true;
      }
      if (targetFiles.length > 0 && gateRun.ran_by_verify && !gateRun.bundled_gate && evaluation.real_approval) {
        evaluation.real_approval = false;
        evaluation.warnings = [...(Array.isArray(evaluation.warnings) ? evaluation.warnings : []), { code: 'gate_not_bundled', field: '--gate-cli' }];
      }
      writeJsonOut(evaluation, flags.out);
      process.exitCode = evaluation.approved ? 0 : 1;
      return;
    }

    fail(3, 'unknown_command');
  } catch (error) {
    const code = error?.code === 'ENOENT' || error instanceof SyntaxError || error instanceof TypeError ? 3 : 2;
    fail(code, error?.message || (code === 3 ? 'invalid_input' : 'runtime_error'));
  }
}

main();
