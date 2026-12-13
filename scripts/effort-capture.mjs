#!/usr/bin/env node
// HH-600 — the Pi client's effort CLI, run by /holycode-hub:verify, /complete and /progress
// (`effort-capture.mjs take` / `usage`). The measuring engine is effort-core.mjs, a byte copy of the
// Claude Code plugin's effort-capture.mjs, so the buffer (~/.holycode-hub/effort/), the segment
// format and the delivery rules are the same for both clients. Pi feeds the engine from its
// extension (src/effort.ts) instead of Claude Code hooks; the one Pi difference is how each model
// is paid for, which the extension records per model (state.usage.piSources) from Pi's own sign-in:
// an API key, a subscription login, or a local model (UNKNOWN). Counts and timestamps only.
// HH-593: `effort-capture.mjs model` prints the model in use (recorded by the extension from the
// session's assistant messages, also without a claim) for the reverse-engineer and adopt-project runs.
// HH-1094: `run-mark <file>` opens a run and `run-usage --since <file>` prints the tokens it used since:
// the extension hands every assistant message of the session and of its fresh-context helpers to the
// open run (Pi keeps no transcript files the engine could read).
import console from 'node:console';
import { realpathSync, rmSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

import { closeRun, loadState, markRun, modelReport, runSince, runUsage, saveState, sinceArgument, stateFileFor, take, usageReport, writeRunMarker } from './effort-core.mjs';

/** The model_usage report with each model's own payment source (UNKNOWN when none was recorded). */
export function piUsageReport(state) {
  const sources = state.usage?.piSources ?? {};
  return usageReport(state, 'UNKNOWN').map((entry) => ({ ...entry, source: sources[entry.model] ?? 'UNKNOWN' }));
}

/**
 * HH-593 — the model in use as a one-entry model_usage array with zero counts (reverse-engineer and
 * adopt-project run without a claim, so `usage` prints [] there); its source is the one Pi recorded
 * with it. `[]` before Pi has recorded any model in this folder.
 */
export function piModelReport(state) {
  const model = state.usage?.model;
  const source = state.usage?.piModelSource ?? state.usage?.piSources?.[model] ?? 'UNKNOWN';
  return modelReport(model, source);
}

/** HH-1094 — the run's model_usage since `since`, each model with the payment source Pi recorded for it. */
export function piRunUsageReport(state, since) {
  const sources = state.usage?.piSources ?? {};
  return runUsage(state, since, 'UNKNOWN').map((entry) => ({ ...entry, source: sources[entry.model] ?? 'UNKNOWN' }));
}

export function run(command, cwd, now, args = []) {
  const file = stateFileFor(cwd);
  const state = loadState(file);
  if (command === 'take') {
    const segments = take(state, now);
    saveState(file, state);
    return JSON.stringify(segments);
  }
  if (command === 'usage') return JSON.stringify(piUsageReport(state));
  if (command === 'model') return JSON.stringify(piModelReport(state));
  if (command === 'run-mark' && typeof args[0] === 'string' && args[0] !== '') {
    // An earlier run's marker goes first: should this mark fail, run-usage then finds none, never a stale one.
    rmSync(path.resolve(cwd, args[0]), { force: true });
    writeRunMarker(path.resolve(cwd, args[0]), now);
    markRun(state, now);
    saveState(file, state);
    return JSON.stringify({ run_started_at: new Date(now).toISOString() });
  }
  if (command === 'run-usage') {
    const marker = sinceArgument(args);
    const since = runSince(marker === null ? null : path.resolve(cwd, marker), now);
    if (since === null) return '[]';
    const report = piRunUsageReport(state, since);
    // The usage was taken: the run stops collecting, so the buffer never grows with the work after it.
    if (state.run?.since === since) {
      closeRun(state, now);
      saveState(file, state);
    }
    return JSON.stringify(report);
  }
  return '';
}

if (process.argv[1] !== undefined && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  try {
    console.log(run(process.argv[2], process.cwd(), Date.now(), process.argv.slice(3)));
  } catch {
    console.log(process.argv[2] === 'run-mark' ? '{}' : '[]');
  }
}
