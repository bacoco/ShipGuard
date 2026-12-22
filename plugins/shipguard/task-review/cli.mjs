import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import {
  SCHEMA_VERSION,
  FORBIDDEN_BLIND_KEYS,
  buildAgentInputBundle,
  compareAssiette,
  createSnapshot,
  detectLeak,
  evaluateReviewState,
  sealAnalysis,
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
  throw new Error('sentinels_file_must_be_array_or_object_with_sentinels');
}

function fail(code, errorCode, message) {
  process.stdout.write(`${JSON.stringify({
    schema_version: SCHEMA_VERSION,
    ok: false,
    error: errorCode,
    message,
  }, null, 2)}\n`);
  process.exitCode = code;
}

function main() {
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
        fail(3, 'missing_repo_or_input', 'snapshot requires --repo or --input');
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
      writeJsonOut(snap, flags.out);
      return;
    }

    if (command === 'bundle') {
      if (!flags.snapshot || !flags.role) {
        fail(3, 'missing_required_flag', 'bundle requires --snapshot and --role');
        return;
      }
      const snapshot = readJsonFile(flags.snapshot);
      const sentinels = loadSentinels(flags.sentinels);
      const seal = flags.seal ? readJsonFile(flags.seal) : undefined;
      const sealedSpecialists = flags.specialists ? readJsonFile(flags.specialists) : undefined;
      const codeExcerpt = flags['code-excerpt'] ? readJsonFile(flags['code-excerpt']) : undefined;
      const result = buildAgentInputBundle(snapshot, {
        target: flags.role,
        seal,
        sealed_specialists: Array.isArray(sealedSpecialists) ? sealedSpecialists : undefined,
        entry_id: flags['entry-id'],
        code_excerpt: codeExcerpt,
        sentinels,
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
      if (!flags.snapshot || !flags.role || !flags.input || !flags.identity || !flags.session) {
        fail(3, 'missing_required_flag', 'seal requires --snapshot, --role, --input, --identity, and --session');
        return;
      }
      const snapshot = readJsonFile(flags.snapshot);
      const content = readJsonFile(flags.input);
      const seal = sealAnalysis(snapshot, {
        role: flags.role,
        phase: flags.phase,
        identity_id: flags.identity,
        session_id: flags.session,
        model_family: flags['model-family'],
        verdict_origin: flags.origin ?? 'live',
        sealed_at: flags['sealed-at'],
        content,
      });
      writeJsonOut(seal, flags.out);
      return;
    }

    if (command === 'check-leak') {
      if (!flags.bundle) {
        fail(3, 'missing_bundle', 'check-leak requires --bundle');
        return;
      }
      const payload = readJsonFile(flags.bundle);
      const sentinels = loadSentinels(flags.sentinels);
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
      });
      writeJsonOut({ schema_version: SCHEMA_VERSION, ...check }, flags.out);
      process.exitCode = check.ok ? 0 : 1;
      return;
    }

    if (command === 'compare-assiette') {
      if (!flags.before || !flags.after) {
        fail(3, 'missing_required_flag', 'compare-assiette requires --before and --after');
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
        fail(3, 'missing_state', 'verify requires --state');
        return;
      }
      const state = readJsonFile(flags.state);
      const sentinels = loadSentinels(flags.sentinels);
      if (flags.repo) {
        const baseRef = flags.base ?? state.snapshot?.base_sha ?? 'HEAD';
        const liveMeta = flags['live-meta'] ? readJsonFile(flags['live-meta']) : {};
        state.current_snapshot = snapshotFromWorktree({
          repoPath: flags.repo,
          baseRef,
          decisions: liveMeta.decisions ?? state.snapshot?.decisions ?? [],
          rules: liveMeta.rules ?? state.snapshot?.rules ?? {},
          tool_binding: liveMeta.tool_binding ?? state.snapshot?.tool_binding ?? {},
          write_tracking: liveMeta.write_tracking ?? state.snapshot?.write_tracking,
          problem_statement: liveMeta.problem_statement ?? state.snapshot?.problem_statement ?? '',
          old_code_entries: liveMeta.old_code_entries ?? state.snapshot?.old_code_entries ?? [],
          new_code_entries: liveMeta.new_code_entries ?? state.snapshot?.new_code_entries ?? [],
          parameters: liveMeta.parameters ?? state.snapshot?.parameters ?? [],
          resources: liveMeta.resources ?? state.snapshot?.resources ?? [],
          tests: liveMeta.tests ?? state.snapshot?.tests ?? [],
          contracts: liveMeta.contracts ?? state.snapshot?.contracts ?? [],
          dependencies: liveMeta.dependencies ?? state.snapshot?.dependencies ?? [],
          manifest: liveMeta.manifest ?? state.snapshot?.manifest ?? {},
          consumer_proofs: liveMeta.consumer_proofs ?? state.snapshot?.consumer_proofs ?? [],
          issue_pr_context: liveMeta.issue_pr_context ?? state.snapshot?.issue_pr_context ?? null,
          generated: liveMeta.generated ?? state.snapshot?.repo_state?.generated ?? [],
        });
      }
      const evaluation = evaluateReviewState(state, {
        sentinels,
        requireDistinctModelFamilies: flags['require-distinct-families'] === 'true',
      });
      writeJsonOut(evaluation, flags.out);
      process.exitCode = evaluation.approved ? 0 : 1;
      return;
    }

    fail(3, 'unknown_command', `supported commands: snapshot, bundle, seal, check-leak, compare-assiette, verify`);
  } catch (error) {
    const code = error?.code === 'ENOENT' || error instanceof SyntaxError ? 3 : 2;
    fail(code, code === 3 ? 'invalid_input' : 'runtime_error', error?.message ?? String(error));
  }
}

main();
