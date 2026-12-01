#!/usr/bin/env node
// Holycode Hub — apply rule deltas (US-019 PROJECT tier; the US-018 framework
// tier was WITHDRAWN by US-044 — no framework rule file ever lands on a
// developer machine any more, and this script writes no framework cache).
// Node >= 20, ESM, ZERO dependencies.
//
// Usage:  node apply-rule-deltas.mjs [--project-root <dir>] < deltas.json
//   stdin = the `rule_deltas` object from a work_claim result ({ project }),
//   or the whole result (`.directive.rule_deltas` is picked). Default project
//   root: the current working directory (the customer repo). Legacy framework
//   keys (`manifest_sha256`, `changed`, `removed` at the top level — sent by
//   servers/plugins predating US-044) are IGNORED: only the project tier is
//   applied.
//
// PROJECT tier (US-019) — `rule_deltas.project` = { changed: [{ path, version,
// sha256, body }], removed: [path] } lands in the CUSTOMER REPO's
// `.project-management/rules/` under --project-root (these are the project's
// own files — customer property), tracked in
// `.project-management/rules/.versions.json`:
//   { "<path>": { "version": n, "sha256": "<sha256 of the body as written>" } }
// The work_claim `rule_cache` request is that file mapped to
// `{ "project": { "<path>": <version> } }` — versions only, never text or
// hashes (the /holycode-hub:claim stub does exactly that; /holycode-hub:sync sends `version`
// back as `base_version` and records the { version, sha256 } project_sync
// returns).
//
// Invariants (tested in __tests__/apply-rule-deltas.test.ts):
//   - a project delta path must be `.project-management/rules/<flat name>.md` (or a repository's
//     own `stack-adapter.<name>.md`, HH-480, or a custom rule
//     `custom/[<folder>/…]<name>.md`, HH-857 — up to four folders, created as needed)
//     AND resolve inside that directory under the project root, and its sha256
//     must be the sha256 of its body — else REFUSED (nothing written);
//   - a project file whose CURRENT sha256 is neither the recorded one nor the
//     incoming one is an UNSYNCED LOCAL EDIT: it is NEVER overwritten — skipped,
//     listed under `project.conflicts`, exit 1 — the user runs /holycode-hub:sync first;
//   - a `project.removed` path only DROPS the `.versions.json` record — "not part of
//     your view" (another repository's stack adapter, HH-480); the file stays;
//   - a `project.deleted` path (HH-860 — the rule was deleted on the Hub; sent only to a
//     client declaring RULE_DELETIONS) DELETES the file and its record, and the custom
//     folders it leaves empty — unless the file holds an unsynced local edit (its sha256
//     is not the recorded one): then it stays, listed under `project.conflicts`, exit 1;
//   - NEVER a network call; prints one JSON line
//     { project: { written, dropped, deleted, refused, conflicts: [path] } }.
import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, readSync, rmdirSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

// A flat name, or a repository's own stack adapter `stack-adapter.<name>.md` (HH-480).
const RULE_PATH = /^(?:[A-Za-z0-9][A-Za-z0-9-]*|stack-adapter\.[a-z0-9][a-z0-9-]{0,62})\.md$/;
// HH-857 — a custom rule: `custom/`, up to four folders, then `<name>.md`; every segment starts
// with a letter or digit, a name holds single dots only (no leading dot, no `..`, no backslash).
// The Hub's contracts/custom-rules.ts holds the same pattern (and refuses Windows device names).
// Folders hold no dot, so a folder can never share a name with a rule file.
const CUSTOM_FOLDER = '[A-Za-z0-9][A-Za-z0-9_-]*';
const CUSTOM_NAME = `${CUSTOM_FOLDER}(?:\\.[A-Za-z0-9_-]+)*`;
const CUSTOM_RULE_PATH = new RegExp(`^custom/(?:${CUSTOM_FOLDER}/){0,4}${CUSTOM_NAME}\\.md$`);
const CUSTOM_RULE_PATH_MAX_LENGTH = 200;
/** The project tier's home inside the customer repo (US-019). */
const PROJECT_RULES_DIR = '.project-management/rules/';
const VERSIONS_FILE = '.versions.json';

function flagValue(argv, name) {
  const flag = argv.indexOf(name);
  return flag !== -1 && argv[flag + 1] ? path.resolve(argv[flag + 1]) : null;
}

function projectRootFrom(argv, cwd) {
  return flagValue(argv, '--project-root') ?? path.resolve(cwd);
}

/**
 * Picks the project tier off stdin. Accepts the whole work_claim result, a
 * rule_deltas object ({ project }), or the LEGACY pre-US-044 shape (framework
 * `changed`/`removed` at the top level — ignored, applied as an empty tier).
 * Anything else is malformed (exit non-zero, nothing written).
 */
function readProjectDeltas(stdin) {
  const parsed = JSON.parse(stdin);
  const deltas = parsed?.directive?.rule_deltas ?? parsed?.rule_deltas ?? parsed;
  const project = deltas?.project;
  if (Array.isArray(project?.changed) && Array.isArray(project?.removed)) return project;
  // Legacy framework-only shape (pre-US-044 server): nothing to apply.
  if (Array.isArray(deltas?.changed) && Array.isArray(deltas?.removed)) {
    return { changed: [], removed: [] };
  }
  throw new Error('stdin is not a rule_deltas object ({ project: { changed, removed } })');
}

const sha256 = (text) => createHash('sha256').update(text).digest('hex');

function readVersions(rulesDir) {
  const file = path.join(rulesDir, VERSIONS_FILE);
  if (!existsSync(file)) return {};
  const parsed = JSON.parse(readFileSync(file, 'utf8'));
  return typeof parsed === 'object' && parsed !== null ? { ...parsed } : {};
}

function writeVersions(rulesDir, versions) {
  const sorted = Object.fromEntries(Object.entries(versions).sort(([a], [b]) => (a < b ? -1 : 1)));
  writeFileSync(path.join(rulesDir, VERSIONS_FILE), `${JSON.stringify(sorted, null, 2)}\n`, 'utf8');
}

/** Absolute target for a project delta path, or null when it must be refused. */
function resolveProjectRule(rulesDir, relPath) {
  if (typeof relPath !== 'string' || !relPath.startsWith(PROJECT_RULES_DIR)) return null;
  const name = relPath.slice(PROJECT_RULES_DIR.length);
  const custom = relPath.length <= CUSTOM_RULE_PATH_MAX_LENGTH && CUSTOM_RULE_PATH.test(name);
  if (!custom && !RULE_PATH.test(name)) return null;
  const target = path.resolve(rulesDir, name);
  if (!target.startsWith(rulesDir + path.sep)) return null;
  // A fixed rule sits directly in the rules folder; a custom rule anywhere under its custom/ folder.
  if (custom) return target.startsWith(path.join(rulesDir, 'custom') + path.sep) ? target : null;
  return path.dirname(target) === rulesDir ? target : null;
}

/** Do two existing paths name one file (a case-insensitive disk folds `Naming.md` and `naming.md`)? */
function sameFile(a, b) {
  const first = statSync(a);
  const second = statSync(b);
  return first.dev === second.dev && first.ino === second.ino;
}

/** HH-860 — removes the custom folders a deleted rule left empty, up to (never including) custom/. */
function pruneEmptyCustomFolders(rulesDir, target) {
  const customDir = path.join(rulesDir, 'custom');
  for (let dir = path.dirname(target); dir.startsWith(customDir + path.sep); dir = path.dirname(dir)) {
    if (readdirSync(dir).length > 0) return;
    rmdirSync(dir);
  }
}

/**
 * HH-860 — applies `project.deleted`: deletes each file and its record, unless it holds an
 * unsynced local edit (kept, listed as a conflict). Returns whether `.versions.json` changed.
 */
function applyDeletions(deleted, rulesDir, versions, summary, changedPaths) {
  let mutated = false;
  // A rename that changes only letter case: on macOS and Windows the new file IS the old one, so
  // deleting the old path would delete the rule just written (or the local copy a conflict kept) —
  // drop the old record only.
  const changedFiles = changedPaths.map((relPath) => resolveProjectRule(rulesDir, relPath)).filter((file) => file !== null && existsSync(file));
  const isChangedFile = (target) => changedFiles.some((file) => sameFile(file, target));
  for (const relPath of deleted) {
    const target = resolveProjectRule(rulesDir, relPath);
    if (target === null) {
      summary.refused += 1;
      continue;
    }
    if (existsSync(target) && !isChangedFile(target)) {
      if (sha256(readFileSync(target, 'utf8')) !== versions[relPath]?.sha256) {
        summary.conflicts.push(relPath); // unsynced local edit — never deleted
        continue;
      }
      unlinkSync(target);
      pruneEmptyCustomFolders(rulesDir, target);
    }
    if (relPath in versions) {
      delete versions[relPath];
      mutated = true;
    }
    summary.deleted += 1;
  }
  return mutated;
}

/**
 * Applies `rule_deltas.project` under `<projectRoot>/.project-management/rules/`
 * (module header). Never overwrites or deletes an unsynced local edit.
 */
export function applyProjectDeltas(project, projectRoot) {
  const rulesDir = path.resolve(projectRoot, PROJECT_RULES_DIR);
  mkdirSync(rulesDir, { recursive: true });
  const versions = readVersions(rulesDir);
  const summary = { written: 0, dropped: 0, deleted: 0, refused: 0, conflicts: [] };
  let mutated = false;

  for (const entry of project.changed) {
    const target = resolveProjectRule(rulesDir, entry?.path);
    const validBody = typeof entry?.body === 'string' && sha256(entry.body) === entry?.sha256;
    if (target === null || !validBody || !Number.isInteger(entry.version)) {
      summary.refused += 1;
      continue;
    }
    if (existsSync(target)) {
      const current = sha256(readFileSync(target, 'utf8'));
      const recorded = versions[entry.path]?.sha256;
      if (current !== recorded && current !== entry.sha256) {
        summary.conflicts.push(entry.path); // unsynced local edit — never overwritten
        continue;
      }
    }
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, entry.body, 'utf8');
    versions[entry.path] = { version: entry.version, sha256: entry.sha256 };
    summary.written += 1;
    mutated = true;
  }

  for (const relPath of project.removed) {
    if (resolveProjectRule(rulesDir, relPath) === null) {
      summary.refused += 1;
      continue;
    }
    if (relPath in versions) {
      delete versions[relPath]; // the record only — the customer's file stays
      summary.dropped += 1;
      mutated = true;
    }
  }

  // Every path this delta names as changed, written or not (a conflict skipped it): none of them may
  // be removed through a deletion of another spelling of the same file.
  const named = project.changed.map((entry) => entry?.path).filter((relPath) => typeof relPath === 'string');
  if (Array.isArray(project.deleted) && applyDeletions(project.deleted, rulesDir, versions, summary, named)) mutated = true;

  if (mutated) writeVersions(rulesDir, versions);
  return summary;
}

/** The one-line JSON summary main() prints: the project tier only (US-044). */
export function applyRuleDeltas(project, projectRoot = process.cwd()) {
  return { project: applyProjectDeltas(project, projectRoot) };
}

/** Exit 1 when anything was refused or a project file was skipped as an unsynced edit. */
function exitCodeFor(summary) {
  return summary.project.refused > 0 || summary.project.conflicts.length > 0 ? 1 : 0;
}

/**
 * Reads ALL of stdin synchronously — robust on a non-blocking PIPE.
 *
 * `readFileSync(0)` throws `EAGAIN` once the piped payload exceeds the OS pipe
 * buffer (~64 KB): a work_claim result carrying several project rules can clear
 * that, so this drains fd 0 in a `readSync` loop instead, retrying on EAGAIN
 * (data not yet available) and stopping at EOF (0 bytes read).
 * Zero-dependency, synchronous — keeps `main()` unchanged in shape.
 */
function readStdinSync() {
  const chunkSize = 65_536;
  const buffer = Buffer.alloc(chunkSize);
  const chunks = [];
  for (;;) {
    let bytesRead;
    try {
      bytesRead = readSync(0, buffer, 0, chunkSize, null);
    } catch (err) {
      // EAGAIN: the pipe has no data ready yet — retry. Any other error is fatal.
      if (err.code === 'EAGAIN') continue;
      if (err.code === 'EOF') break;
      throw err;
    }
    if (bytesRead === 0) break; // EOF
    chunks.push(Buffer.from(buffer.subarray(0, bytesRead)));
  }
  return Buffer.concat(chunks).toString('utf8');
}

function main() {
  const argv = process.argv.slice(2);
  const summary = applyRuleDeltas(
    readProjectDeltas(readStdinSync()),
    projectRootFrom(argv, process.cwd()),
  );
  process.stdout.write(`${JSON.stringify(summary)}\n`);
  process.exitCode = exitCodeFor(summary);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
