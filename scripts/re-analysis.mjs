#!/usr/bin/env node
// Reverse-engineer analysis file (HH-1104) — the analysis of a legacy codebase is built, counted and
// sent from disk, so the model never retypes it. The reverse-engineer command calls this script; it
// does the file work deterministically and prints one JSON object to relay.
//
//   merge [--out FILE] [--set-aside] <report.json | directory>...
//                          merges the reports the analysis passes wrote into ONE analysis file
//                          (default .project-management/reverse-engineer/analysis.json). Reports are
//                          read in the order of their file names; every item is kept as written.
//                          A report may say `schema_version` 2 (HH-1101): rules as objects, `decisions`,
//                          and slices per module, whose positions follow their module when two reports
//                          describing it are made one; and (HH-1106) questions with their context,
//                          evidence paths and options, and `spec_divergences` — where the legacy code
//                          disagrees with its own documentation; and (HH-1107) per module the
//                          `acceptance_criteria` taken from the legacy tests and requirement documents,
//                          whose rule, endpoint and screen positions follow their module like slices;
//                          and (HH-1108) a typed data model — fields and relations as objects, each
//                          entity's target_mapping — and `db_enforced_invariants`, what the legacy
//                          database itself enforces (a relation or invariant naming an entity the
//                          data model does not have is a named error); and (HH-1109) `state_machines`,
//                          `permissions`, `jobs` and `parity_fixtures` — the paths of the legacy fixtures,
//                          never their contents (a transition to an undeclared state, a role no permission
//                          names, a job whose owner module the analysis does not have and a path that is
//                          not a safe relative one are named errors; one machine (entity and field), one
//                          permission decision, one job (name) or one fixture (path) described by several
//                          reports is made one, its lists joined — a value they disagree on is a CONFLICT).
//                          Nothing is ever shortened: a value over a limit is a named error giving
//                          its path, and no file is written. With --set-aside the entries of a list
//                          beyond its limit are moved, whole, to not-sent.json next to the analysis.
//   counts <file>          the file's size, sha256 and counts per kind of item — counted exactly as
//                          the Hub counts what it received — and how it travels (INLINE or UPLOAD).
//   compare <file>         reads the counts the Hub answered (`received`) as JSON on stdin and names
//                          every count that differs from the file's.
//   check <file> [--openapi-file FILE] [--registry FILE] [--accept-missed]
//                          (HH-1113) before the send, on this machine only: the legacy OpenAPI operations no
//                          endpoint of the analysis covers, the modules, entities (tables), integrations, roles,
//                          screens (routes) and jobs (schedules) of the shared registry
//                          (.project-management/reverse-engineer/registry.json, read when it exists) that the
//                          analysis misses or whose owning module it lacks — these block the send (ITEMS_MISSED) —
//                          and, as warnings, entities and integrations whose names are near duplicates (never
//                          merged), analysis items the registry does not list and owners that differ.
//                          --accept-missed: the user decided each missed item; every one is still listed.
//   upload <url> <file> [--sha256 HEX]
//                          sends the file to the one-time link project_analysis_upload answered and
//                          prints what the Hub found: the counts it received next to the file's, or
//                          the problems by field path.
//   openapi <file>         the legacy system's OpenAPI description (JSON or YAML): its size, sha256 and
//                          format, and every line that looks like a secret — a credential, an address
//                          with a password, a password/token/key field with a value — by line number and
//                          kind, never the value. A file with one is SECRETS_FOUND and is not to be sent.
//   upload <url> <file> --openapi [--sha256 HEX]
//                          sends that OpenAPI file the same way (looked at for secrets again first: one
//                          found sends nothing) and prints the Hub's `state`, or its problems by path.
//   parts <file>           only for a shell that cannot reach the Hub: cuts the file into numbered part
//                          files (parts/part-0001.json … next to it) and a manifest of their hashes, to
//                          be sent one by one with project_analysis_upload action "part". The Hub puts
//                          them together into this very file — the same bytes and sha256 as an upload.
//
// The link is a credential: it is never printed, in a result or in an error. The file goes only to
// the Hub this directory's pointer names — a pointer that names none sends nothing — and never after
// a redirect. Zero dependencies (Node stdlib).
import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { pathToFileURL, URL } from 'node:url';

export const ANALYSIS_DIR = path.join('.project-management', 'reverse-engineer');
export const ANALYSIS_FILE = path.join(ANALYSIS_DIR, 'analysis.json');
export const NOT_SENT_FILE = 'not-sent.json';
const POINTER_FILE = path.join('.project-management', 'hub-pointer.md');

/** The largest file the Hub's upload link takes (4 MiB). */
export const UPLOAD_MAX_BYTES = 4 * 1024 * 1024;
/** A file up to this size may travel inside the tool call; a larger one is uploaded. */
export const INLINE_MAX_BYTES = 60_000;
/** The upload never hangs (explicit timeout on every outside call). */
export const UPLOAD_TIMEOUT_MS = 120_000;
/**
 * How large a part is made (its items as text, in bytes). A part is typed by the model as the arguments
 * of one tool call, so it stays small: 8 000 bytes of JSON are roughly 2 000 to 2 700 output tokens —
 * under the smallest reply limit of the models this runs on, and a mistyped character costs one such
 * part, not the file. A 400 KB analysis is about 60 parts; the largest file (4 MiB) at most 1 050.
 */
export const PART_TARGET_BYTES = 8_000;
/** The largest part the Hub takes: one value that cannot be divided (a long text) may exceed the target, never this. */
export const PART_MAX_BYTES = 32_768;
/** The most the parts of one file may hold together: every value repeats its place, so a little more than the file. */
export const PARTS_MAX_STORED_BYTES = 2 * UPLOAD_MAX_BYTES;
/** The most parts the Hub takes for one file. */
export const MAX_PARTS = 1_200;
export const PARTS_DIR = 'parts';
export const PARTS_MANIFEST = 'manifest.json';
/** The most problems one answer lists; `problems_total` counts all of them. */
export const MAX_PROBLEMS = 100;
export const FINDING_SEVERITIES = Object.freeze(['CRITICAL', 'HIGH', 'MEDIUM', 'LOW', 'INFO']);

// --- The shape and limits of an analysis ------------------------------------
// Mirrors the `analysis` input of project_reverse_engineer. A parity test on the Hub's side derives
// this same table from the tool's published schema, so the two cannot drift.

const text = (max) => Object.freeze({ text: max });
const list = (max, of) => Object.freeze({ list: max, of });
const fields = (shape) => Object.freeze({ fields: Object.freeze(shape) });
const VALUE = Object.freeze({ value: true });
const NAME = text(200);
const TEXT = text(2_000);
const PATH = text(300);
const NAMES = list(50, NAME);
const PATHS = list(20, PATH);
const STACK = fields({ summary: TEXT, languages: NAMES, frameworks: NAMES, databases: NAMES });
/** A value of either shape: a text, or an object of the given fields (HH-1101: a rule of either version). */
const either = (...shapes) => Object.freeze({ either: Object.freeze(shapes) });
/** HH-1101 — positions (from 0) in a module's list. */
const POSITIONS = list(50, VALUE);
/** HH-1107 — a part (given, when or then) of an acceptance criterion. */
const CRITERION_PART = text(450);
/** HH-1106 — the most unresolved questions a version-1 analysis holds (a version-2 one: the shape's limit). */
export const V1_QUESTIONS_MAX = 50;
/** HH-1108 — an invariant's description and target strategy, and a target mapping's lock replacement. */
const INVARIANT_TEXT = text(600);
/** HH-1108 — a typed field, relation and target mapping of a version-2 entity. */
const FIELD = fields({ name: NAME, type: NAME, nullable: VALUE, enum: list(100, NAME), unique: VALUE, index: VALUE, default: NAME });
const RELATION = fields({ target: NAME, cardinality: VALUE, on_delete: VALUE, field: NAME, description: TEXT });
const TARGET_MAPPING = fields({ strategy: VALUE, needs_transaction: VALUE, lock_replacement: INVARIANT_TEXT });
/** HH-1109 — a state machine and its transitions, a permission decision, a background job and a parity fixture (a path, never contents). */
const STATE_MACHINE = fields({
  entity: NAME,
  field: NAME,
  states: NAMES,
  transitions: list(200, fields({ from: NAME, to: NAME, actor_role: NAME, guard: TEXT, side_effects: list(10, TEXT) })),
  evidence_path: PATH,
});
const PERMISSION = fields({ role: NAME, permission: NAME, scope: NAME, evidence_path: PATH });
const JOB = fields({ name: NAME, schedule: NAME, owner_module: NAME, idempotent: VALUE, description: TEXT, evidence_path: PATH });
const PARITY_FIXTURE = fields({ path: PATH, description: TEXT, modules: NAMES });

export const ANALYSIS_SHAPE = fields({
  schema_version: VALUE,
  source_stack: STACK,
  target_stack: STACK,
  modules: list(
    150,
    fields({
      name: NAME,
      purpose: TEXT,
      business_rules: list(50, either(TEXT, fields({ text: TEXT, kind: VALUE, evidence_path: PATH, group: NAME }))),
      evidence_paths: PATHS,
      endpoints: list(50, fields({ method: VALUE, path: PATH })),
      screens: NAMES,
      entities: NAMES,
      size: VALUE,
      slices: list(50, fields({ name: NAME, rules: POSITIONS, endpoints: POSITIONS, screens: POSITIONS })),
      acceptance_criteria: list(
        60,
        fields({ given: CRITERION_PART, when: CRITERION_PART, then: CRITERION_PART, source_path: PATH, rule: VALUE, endpoint: VALUE, screen: VALUE }),
      ),
    }),
  ),
  data_model: fields({
    entities: list(
      200,
      fields({ name: NAME, description: TEXT, fields: list(150, either(NAME, FIELD)), relations: list(50, either(NAME, RELATION)), target_mapping: TARGET_MAPPING }),
    ),
    db_enforced_invariants: list(300, fields({ kind: VALUE, entity: NAME, description: INVARIANT_TEXT, evidence_path: PATH, target_strategy: INVARIANT_TEXT })),
  }),
  integrations: list(100, fields({ name: NAME, kind: NAME, direction: VALUE, description: TEXT, evidence_paths: PATHS })),
  findings: list(300, fields({ category: NAME, severity: VALUE, summary: TEXT, evidence_path: PATH })),
  unresolved_questions: list(
    300,
    fields({ question: TEXT, context: TEXT, default: TEXT, impact: TEXT, priority: VALUE, blocks_modules: NAMES, evidence_paths: PATHS, options: list(6, text(300)) }),
  ),
  decisions: list(300, fields({ question: TEXT, answer: TEXT, reason: TEXT, modules: NAMES })),
  spec_divergences: list(300, fields({ kind: VALUE, summary: TEXT, doc_path: PATH, code_path: PATH, modules: NAMES })),
  state_machines: list(100, STATE_MACHINE),
  permissions: list(1_000, PERMISSION),
  jobs: list(200, JOB),
  parity_fixtures: list(500, PARITY_FIXTURE),
});

/** HH-1109 — the lists only a version-2 analysis has at its top level. */
const V2_ONLY_LISTS = Object.freeze(['spec_divergences', 'state_machines', 'permissions', 'jobs', 'parity_fixtures']);

/**
 * HH-1106 — the shape an analysis is held to: a version-1 analysis keeps its own question limit, and a question's
 * evidence paths and options, the spec divergences, (HH-1107) a module's acceptance criteria and (HH-1108) typed
 * fields and relations, an entity's target mapping and the database-enforced invariants, and (HH-1109) the state
 * machines, permissions, jobs and parity fixtures are version 2 only (the Hub refuses them in version 1, where an
 * entity's fields and relations are names).
 */
export function analysisShape(analysis) {
  if (analysis?.schema_version === 2) return ANALYSIS_SHAPE;
  const without = (shape, keys) => Object.fromEntries(Object.entries(shape).filter(([key]) => !keys.includes(key)));
  const question = without(ANALYSIS_SHAPE.fields.unresolved_questions.of.fields, ['evidence_paths', 'options']);
  const module = without(ANALYSIS_SHAPE.fields.modules.of.fields, ['acceptance_criteria']);
  const entity = { ...without(ANALYSIS_SHAPE.fields.data_model.fields.entities.of.fields, ['target_mapping']), fields: NAMES, relations: NAMES };
  return fields({
    ...without(ANALYSIS_SHAPE.fields, V2_ONLY_LISTS),
    modules: list(ANALYSIS_SHAPE.fields.modules.list, fields(module)),
    data_model: fields({ entities: list(ANALYSIS_SHAPE.fields.data_model.fields.entities.list, fields(entity)) }),
    unresolved_questions: list(V1_QUESTIONS_MAX, fields(question)),
  });
}

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const at = (base, key) => (base === '' ? String(key) : `${base}.${key}`);
/** A value as text with its keys in one order, so two items that say the same compare equal. */
const canonical = (value) =>
  JSON.stringify(value, (_key, v) => (isObject(v) ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, v[k]])) : v));
const same = (a, b) => canonical(a) === canonical(b);
const sha256Of = (bytes) => createHash('sha256').update(bytes).digest('hex');
/** An item's name as the Hub reads it (surrounding spaces do not count). */
const nameOf = (value) => (isObject(value) && typeof value.name === 'string' && value.name.trim() !== '' ? value.name.trim() : undefined);

// --- Counts -----------------------------------------------------------------

const listOf = (value) => (Array.isArray(value) ? value : []);
const total = (items, key) => items.reduce((sum, item) => sum + listOf(item?.[key]).length, 0);

/** How many items of each kind an analysis holds — the Hub's `received`, field for field. */
export function countAnalysis(analysis) {
  const modules = listOf(analysis?.modules);
  const entities = listOf(analysis?.data_model?.entities);
  const findings = listOf(analysis?.findings);
  return {
    modules: modules.length,
    rules: total(modules, 'business_rules'),
    endpoints: total(modules, 'endpoints'),
    screens: total(modules, 'screens'),
    entities: entities.length,
    fields: total(entities, 'fields'),
    relations: total(entities, 'relations'),
    integrations: listOf(analysis?.integrations).length,
    findings_by_severity: Object.fromEntries(FINDING_SEVERITIES.map((severity) => [severity, findings.filter((f) => f?.severity === severity).length])),
    questions: listOf(analysis?.unresolved_questions).length,
    // HH-1101 / HH-1106 / HH-1107 / HH-1108 / HH-1109 — a version-2 analysis is also counted by its decisions, slices,
    // spec divergences, acceptance criteria, database-enforced invariants, state machines and their transitions,
    // permissions, jobs and parity fixtures, as the Hub counts it.
    ...(analysis?.schema_version === 2
      ? {
          decisions: listOf(analysis?.decisions).length,
          slices: total(modules, 'slices'),
          spec_divergences: listOf(analysis?.spec_divergences).length,
          acceptance_criteria: total(modules, 'acceptance_criteria'),
          db_enforced_invariants: listOf(analysis?.data_model?.db_enforced_invariants).length,
          state_machines: listOf(analysis?.state_machines).length,
          transitions: total(listOf(analysis?.state_machines), 'transitions'),
          permissions: listOf(analysis?.permissions).length,
          jobs: listOf(analysis?.jobs).length,
          parity_fixtures: listOf(analysis?.parity_fixtures).length,
        }
      : {}),
  };
}

/** Every count that differs between the file and what the Hub answered, as `{ field, local, received }`. */
export function differingCounts(local, received) {
  const flat = (counts) => {
    const { findings_by_severity: bySeverity, ...plain } = isObject(counts) ? counts : {};
    return { ...plain, ...Object.fromEntries(Object.entries(isObject(bySeverity) ? bySeverity : {}).map(([k, v]) => [`findings_by_severity.${k}`, v])) };
  };
  const mine = flat(local);
  const theirs = flat(received);
  return [...new Set([...Object.keys(mine), ...Object.keys(theirs)])]
    .filter((field) => mine[field] !== theirs[field])
    .map((field) => ({ field, local: mine[field] ?? null, received: theirs[field] ?? null }));
}

// --- Limits -----------------------------------------------------------------

/**
 * Every value of `value` the Hub would refuse for its size or its name: a list over its count, a text
 * over its length, a field the analysis does not have. `inside` names the nearest named item.
 */
export function limitProblems(value, shape = ANALYSIS_SHAPE, base = '', inside = undefined) {
  if (value === null || value === undefined || shape.value) return [];
  if (shape.either !== undefined) return limitProblems(value, shape.either.find((one) => (typeof value === 'string') === (one.text !== undefined)) ?? shape.either[0], base, inside);
  const where = inside === undefined ? {} : { in: inside };
  if (shape.text !== undefined) {
    if (typeof value !== 'string') return [{ error: 'UNEXPECTED_VALUE', path: base, ...where }];
    // Counted as written: surrounding spaces count here, so nothing the Hub would refuse passes.
    const actual = value.length;
    return actual > shape.text ? [{ error: 'OVER_LIMIT', path: base, limit: shape.text, actual, unit: 'characters', ...where }] : [];
  }
  if (shape.list !== undefined) {
    if (!Array.isArray(value)) return [{ error: 'UNEXPECTED_VALUE', path: base, ...where }];
    const over = value.length > shape.list ? [{ error: 'OVER_LIMIT', path: base, limit: shape.list, actual: value.length, unit: 'entries', ...where }] : [];
    const entry = (item, i) => (item === null || item === undefined ? [{ error: 'UNEXPECTED_VALUE', path: at(base, i), ...where }] : limitProblems(item, shape.of, at(base, i), nameOf(item) ?? inside));
    return over.concat(value.flatMap(entry));
  }
  if (!isObject(value)) return [{ error: 'UNEXPECTED_VALUE', path: base, ...where }];
  return Object.keys(value).flatMap((key) =>
    shape.fields[key] === undefined ? [{ error: 'UNKNOWN_FIELD', path: at(base, key), ...where }] : limitProblems(value[key], shape.fields[key], at(base, key), inside),
  );
}

/**
 * Moves the entries of every list beyond its limit out of `value` (changed in place), whole and in
 * order, and returns them by path. Texts are never touched.
 */
export function setAside(value, shape = ANALYSIS_SHAPE, base = '', inside = undefined) {
  if (shape.list !== undefined && Array.isArray(value)) {
    const moved = value.length > shape.list ? [{ path: base, ...(inside === undefined ? {} : { in: inside }), limit: shape.list, items: value.splice(shape.list) }] : [];
    return moved.concat(value.flatMap((item, i) => setAside(item, shape.of, at(base, i), nameOf(item) ?? inside)));
  }
  if (shape.fields !== undefined && isObject(value)) {
    return Object.keys(value).flatMap((key) => (shape.fields[key] === undefined ? [] : setAside(value[key], shape.fields[key], at(base, key), inside)));
  }
  return [];
}

// --- Merge ------------------------------------------------------------------

/** Where each list a report may hold goes in the analysis. */
const REPORT_LISTS = Object.freeze({
  modules: 'modules',
  entities: 'entities',
  integrations: 'integrations',
  findings: 'findings',
  questions: 'unresolved_questions',
  unresolved_questions: 'unresolved_questions',
  decisions: 'decisions',
  spec_divergences: 'spec_divergences',
  db_enforced_invariants: 'db_enforced_invariants',
  state_machines: 'state_machines',
  permissions: 'permissions',
  jobs: 'jobs',
  parity_fixtures: 'parity_fixtures',
});
const trimmed = (value) => (typeof value === 'string' ? value.trim() : value);
/**
 * HH-1109 — what makes two entries of a list one: the same machine (entity and field — none is null), the same
 * permission decision (role, permission and scope), the same job (name) and the same fixture (path, as written:
 * the Hub keeps it unchanged). Several reports describing one are made one entry (`uniteByKey`).
 */
const UNITED_LISTS = Object.freeze({
  state_machines: (m) => [trimmed(m?.entity), trimmed(m?.field) ?? null],
  permissions: (p) => [trimmed(p?.role), trimmed(p?.permission), trimmed(p?.scope) ?? null],
  jobs: (job) => trimmed(job?.name),
  parity_fixtures: (fixture) => fixture?.path,
});
const STACKS = Object.freeze(['source_stack', 'target_stack']);
/** The descriptions of two reports about the same item are both kept, joined. */
const JOINED_TEXTS = new Set(['purpose', 'description']);

/** The report files named by the arguments (a directory stands for its .json files), in file-name order. */
export function reportFiles(cwd, args) {
  const files = args.flatMap((arg) => {
    const full = path.resolve(cwd, arg);
    if (existsSync(full) && statSync(full).isDirectory()) {
      return readdirSync(full)
        .filter((entry) => entry.endsWith('.json'))
        .map((entry) => path.join(full, entry));
    }
    return [full];
  });
  const byName = (a, b) => (path.basename(a) < path.basename(b) ? -1 : path.basename(a) > path.basename(b) ? 1 : a < b ? -1 : a > b ? 1 : 0);
  return [...new Set(files)].sort(byName);
}

/** One report: its stacks, its lists by the analysis' own names, and the keys an analysis has no place for. */
function readReport(cwd, file) {
  const report = path.relative(cwd, file) || file;
  let json;
  try {
    json = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    json = null;
  }
  const out = { report, stacks: {}, lists: {}, notMerged: [], problems: [] };
  if (!isObject(json)) return { ...out, problems: [{ error: 'REPORT_NOT_READABLE', report }] };
  const { data_model: dataModel, ...rest } = json;
  // `data_model` holds the entities and (HH-1108) the database-enforced invariants; a report may also name them at its
  // top level — both are kept.
  const IN_DATA_MODEL = ['entities', 'db_enforced_invariants'];
  const inDataModel = isObject(dataModel) ? Object.entries(dataModel).map(([key, value]) => [IN_DATA_MODEL.includes(key) ? key : `data_model.${key}`, value]) : dataModel === undefined ? [] : [['data_model', dataModel]];
  for (const [key, value] of [...Object.entries(rest), ...inDataModel]) {
    if (STACKS.includes(key) || key === 'schema_version') out.stacks[key] = value;
    else if (REPORT_LISTS[key] === undefined) out.notMerged.push({ report, key, entries: Array.isArray(value) ? value.length : 1 });
    else if (!Array.isArray(value)) out.problems.push({ error: 'UNEXPECTED_VALUE', path: key, report });
    else out.lists[REPORT_LISTS[key]] = (out.lists[REPORT_LISTS[key]] ?? []).concat(value);
  }
  return out;
}

/** HH-1101 — each field of a slice and the module list it names positions in. */
const SLICE_LISTS = Object.freeze({ rules: 'business_rules', endpoints: 'endpoints', screens: 'screens' });

/**
 * HH-1101 — a position of the second description, moved to where the entry it names now is in the merged
 * module. A position that names no entry of the second description stays one that names none: it is moved
 * past the merged list, so the Hub still sees it names nothing, never another entry.
 */
function rebasedPosition(first, second, list, position) {
  if (!Number.isInteger(position) || position < 0) return position;
  const entry = listOf(second[list])[position];
  return entry === undefined ? listOf(first[list]).length + position : listOf(first[list]).findIndex((kept) => same(kept, entry));
}

/** HH-1101 — the second description's slices, their positions rebased into the merged module. */
function rebasedSlices(first, second) {
  return listOf(second.slices).map((slice) =>
    isObject(slice)
      ? {
          ...slice,
          ...Object.fromEntries(
            Object.entries(SLICE_LISTS)
              .filter(([field]) => slice[field] !== undefined)
              .map(([field, list]) => [field, listOf(slice[field]).map((position) => rebasedPosition(first, second, list, position))]),
          ),
        }
      : slice,
  );
}

/** HH-1107 — each field of an acceptance criterion that names a position, and the module list it names it in. */
const CRITERION_LISTS = Object.freeze({ rule: 'business_rules', endpoint: 'endpoints', screen: 'screens' });

/** HH-1107 — the second description's acceptance criteria, the positions they name rebased into the merged module. */
function rebasedCriteria(first, second) {
  return listOf(second.acceptance_criteria).map((criterion) =>
    isObject(criterion)
      ? {
          ...criterion,
          ...Object.fromEntries(
            Object.entries(CRITERION_LISTS)
              .filter(([field]) => Number.isInteger(criterion[field]))
              .map(([field, list]) => [field, rebasedPosition(first, second, list, criterion[field])]),
          ),
        }
      : criterion,
  );
}

/** Adds to the first description's list each entry of `entries` it does not hold yet. */
function joinNew(first, key, entries) {
  first[key] = listOf(first[key]).concat(entries.filter((entry) => !listOf(first[key]).some((kept) => same(kept, entry))));
}

const NONE_KEPT = new Set();
/**
 * HH-1109 — in entries united by key: the key's own parts (equal once trimmed) and the cited source file keep the
 * first report's value; two reports citing different files for one decision, job or machine is no conflict.
 */
const UNITED_KEPT_FIRST = new Set(['entity', 'field', 'role', 'permission', 'scope', 'path', 'evidence_path']);

/** Folds a second description of the same item into the first: lists joined without repeats, nothing lost. */
function foldInto(first, second, shape, base, reports, inside = first.name, keptFirst = NONE_KEPT) {
  const problems = [];
  for (const [key, value] of Object.entries(second)) {
    const kind = shape.fields[key];
    if (key === 'name' || key === 'slices' || key === 'acceptance_criteria') continue;
    if (first[key] === undefined || first[key] === null) first[key] = value;
    else if (keptFirst.has(key)) continue;
    else if (value === undefined || value === null || same(first[key], value)) continue;
    else if (kind?.list !== undefined && Array.isArray(first[key]) && Array.isArray(value)) {
      for (const entry of value) if (!first[key].some((kept) => same(kept, entry))) first[key].push(entry);
    } else if (JOINED_TEXTS.has(key) && typeof first[key] === 'string' && typeof value === 'string') {
      if (!first[key].includes(value)) first[key] = `${first[key]} ${value}`;
    }
    else problems.push({ error: 'CONFLICT', path: at(base, key), ...(inside === undefined ? {} : { in: inside }), reports });
  }
  // HH-1101 / HH-1107 — slices and acceptance criteria last, once the lists they name positions in are joined.
  if (second.slices !== undefined && second.slices !== null) joinNew(first, 'slices', rebasedSlices(first, second));
  if (second.acceptance_criteria !== undefined && second.acceptance_criteria !== null) joinNew(first, 'acceptance_criteria', rebasedCriteria(first, second));
  return problems;
}

/** The items of one list over all reports, in order; items with the same name become one. */
function uniteByName(entries, shape, base) {
  const items = [];
  const merged = [];
  const problems = [];
  const seen = new Map();
  for (const { item, report } of entries) {
    const name = nameOf(item);
    const known = name === undefined ? undefined : seen.get(name);
    if (known === undefined) {
      if (name !== undefined) seen.set(name, { index: items.length, reports: [report] });
      items.push(JSON.parse(JSON.stringify(item)));
      continue;
    }
    known.reports.push(report);
    problems.push(...foldInto(items[known.index], item, shape, at(base, known.index), known.reports));
  }
  for (const [name, { reports }] of seen) if (reports.length > 1) merged.push({ path: base, name, reports });
  return { items, merged, problems };
}

/**
 * HH-1109 — the entries of one list over all reports, in order; entries `keyOf` says are one are folded into the
 * first (lists joined without repeats, a missing value taken, a description joined, the key and the cited file kept
 * from the first report; any other difference a CONFLICT).
 */
function uniteByKey(entries, keyOf, shape, base) {
  const items = [];
  const problems = [];
  const seen = new Map();
  for (const { item, report } of entries) {
    const key = isObject(item) ? JSON.stringify(keyOf(item)) : undefined;
    const known = key === undefined ? undefined : seen.get(key);
    if (known === undefined) {
      if (key !== undefined) seen.set(key, { index: items.length, reports: [report] });
      items.push(JSON.parse(JSON.stringify(item)));
      continue;
    }
    if (!known.reports.includes(report)) known.reports.push(report);
    const first = items[known.index];
    problems.push(...foldInto(first, item, shape, at(base, known.index), known.reports, trimmed(first.entity ?? first.name ?? first.role ?? first.path), UNITED_KEPT_FIRST));
  }
  return { items, problems };
}

/** The stack every report that names one agrees on. */
function stackOf(reports, key) {
  const named = reports.filter((r) => r.stacks[key] !== undefined);
  const other = named.find((r) => !same(r.stacks[key], named[0].stacks[key]));
  if (other !== undefined) return { problems: [{ error: 'CONFLICT', path: key, reports: [named[0].report, other.report] }] };
  return named.length === 0 ? { problems: [{ error: 'MISSING_SECTION', path: key }] } : { value: named[0].stacks[key], problems: [] };
}

/** The analysis the reports hold together, with what was united and what has no place in an analysis. */
function mergeReports(reports) {
  const all = (key) => reports.flatMap((r) => (r.lists[key] ?? []).map((item) => ({ item, report: r.report })));
  const source = stackOf(reports, 'source_stack');
  const target = stackOf(reports, 'target_stack');
  // HH-1101 — the version, when a report names one: every report that names it agrees.
  const version = reports.some((r) => r.stacks.schema_version !== undefined) ? stackOf(reports, 'schema_version') : { problems: [] };
  const modules = uniteByName(all('modules'), ANALYSIS_SHAPE.fields.modules.of, 'modules');
  const entities = uniteByName(all('entities'), ANALYSIS_SHAPE.fields.data_model.fields.entities.of, 'data_model.entities');
  // HH-1108 — an invariant two reports describe alike is one invariant (one acceptance criterion on the Hub).
  const invariants = all('db_enforced_invariants')
    .map((e) => e.item)
    .filter((item, i, items) => items.findIndex((other) => same(other, item)) === i);
  // HH-1109 — a machine, permission decision, job or fixture several reports describe is one entry.
  const united = Object.fromEntries(
    Object.entries(UNITED_LISTS)
      .filter(([key]) => all(key).length > 0)
      .map(([key, keyOf]) => [key, uniteByKey(all(key), keyOf, ANALYSIS_SHAPE.fields[key].of, key)]),
  );
  const analysis = {
    ...(version.value === undefined ? {} : { schema_version: version.value }),
    source_stack: source.value,
    target_stack: target.value,
    modules: modules.items,
    data_model: { entities: entities.items, ...(invariants.length === 0 ? {} : { db_enforced_invariants: invariants }) },
    integrations: all('integrations').map((e) => e.item),
    findings: all('findings').map((e) => e.item),
    unresolved_questions: all('unresolved_questions').map((e) => e.item),
    ...(all('decisions').length === 0 ? {} : { decisions: all('decisions').map((e) => e.item) }),
    ...(all('spec_divergences').length === 0 ? {} : { spec_divergences: all('spec_divergences').map((e) => e.item) }),
    ...Object.fromEntries(Object.entries(united).map(([key, { items }]) => [key, items])),
  };
  const problems = [
    ...reports.flatMap((r) => r.problems),
    ...source.problems,
    ...target.problems,
    ...version.problems,
    ...modules.problems,
    ...entities.problems,
    ...Object.values(united).flatMap((list) => list.problems),
  ];
  if (modules.items.length === 0) problems.push({ error: 'MISSING_SECTION', path: 'modules' });
  return { analysis, merged: [...modules.merged, ...entities.merged], notMerged: reports.flatMap((r) => r.notMerged), problems };
}

/**
 * Every question, decision (HH-1101), spec divergence (HH-1106), parity fixture or job owner (HH-1109) that names a
 * module the analysis does not have (the Hub refuses those).
 */
function unknownModules(analysis) {
  const names = new Set(analysis.modules.map(nameOf));
  const unknown = (list, field) =>
    listOf(analysis[list]).flatMap((item, i) =>
      listOf(item?.[field]).flatMap((module, j) =>
        typeof module === 'string' && !names.has(module.trim()) ? [{ error: 'UNKNOWN_MODULE', path: `${list}.${i}.${field}.${j}`, module }] : [],
      ),
    );
  const owners = listOf(analysis.jobs).flatMap((job, i) =>
    typeof job?.owner_module === 'string' && job.owner_module.trim() !== '' && !names.has(job.owner_module.trim())
      ? [{ error: 'UNKNOWN_MODULE', path: `jobs.${i}.owner_module`, module: job.owner_module }]
      : [],
  );
  return [
    ...unknown('unresolved_questions', 'blocks_modules'),
    ...unknown('decisions', 'modules'),
    ...unknown('spec_divergences', 'modules'),
    ...unknown('parity_fixtures', 'modules'),
    ...owners,
  ];
}

const blank = (value) => typeof value !== 'string' || value.trim() === '';

/** HH-1106 — the most questions one version-2 analysis opens: its unresolved questions and spec divergences together. */
export const V2_QUESTIONS_TOTAL_MAX = 300;

/** HH-1107 — the parts every acceptance criterion names. */
const CRITERION_FIELDS = Object.freeze(['given', 'when', 'then', 'source_path']);

/**
 * HH-1106 — what a version-2 analysis needs beyond each value's own limit (the Hub refuses the rest): a question's
 * `context`, the `code_path` of a spec divergence whose code contradicts the documentation, no more questions
 * and divergences together than the Hub opens, and (HH-1107) the given, when, then and source path of every
 * acceptance criterion.
 */
function missingFields(analysis) {
  if (analysis.schema_version !== 2) return [];
  const opened = listOf(analysis.unresolved_questions).length + listOf(analysis.spec_divergences).length;
  const total = opened > V2_QUESTIONS_TOTAL_MAX ? [{ error: 'OVER_LIMIT', path: 'spec_divergences', limit: V2_QUESTIONS_TOTAL_MAX, actual: opened, unit: 'questions' }] : [];
  const questions = listOf(analysis.unresolved_questions).flatMap((q, i) => (blank(q?.context) ? [{ error: 'MISSING_FIELD', path: `unresolved_questions.${i}.context` }] : []));
  const divergences = listOf(analysis.spec_divergences).flatMap((d, i) =>
    d?.kind === 'CODE_CONTRADICTS_DOCS' && blank(d?.code_path) ? [{ error: 'MISSING_FIELD', path: `spec_divergences.${i}.code_path` }] : [],
  );
  const criteria = listOf(analysis.modules).flatMap((module, i) =>
    listOf(module?.acceptance_criteria).flatMap((criterion, j) =>
      CRITERION_FIELDS.filter((field) => blank(criterion?.[field])).map((field) => ({ error: 'MISSING_FIELD', path: `modules.${i}.acceptance_criteria.${j}.${field}`, ...(nameOf(module) === undefined ? {} : { in: nameOf(module) }) })),
    ),
  );
  return [...total, ...questions, ...divergences, ...criteria];
}

/** HH-1108 — the parts every typed field, relation and database-enforced invariant names, and a target mapping's strategy. */
const TYPED_FIELD_PARTS = Object.freeze(['name', 'type']);
const RELATION_PARTS = Object.freeze(['target', 'cardinality']);
const INVARIANT_PARTS = Object.freeze(['kind', 'entity', 'description', 'evidence_path', 'target_strategy']);
/** HH-1108 — the closed values the Hub takes (its contract's enums) and the parts that are yes or no. */
const CLOSED_VALUES = Object.freeze({
  cardinality: ['ONE_TO_ONE', 'ONE_TO_MANY', 'MANY_TO_ONE', 'MANY_TO_MANY'],
  on_delete: ['CASCADE', 'RESTRICT', 'SET_NULL', 'SET_DEFAULT', 'NO_ACTION'],
  strategy: ['EMBED', 'REFERENCE', 'OWN'],
  kind: ['TRIGGER', 'RLS', 'CHECK', 'UNIQUE', 'FUNCTION'],
});
const YES_NO_PARTS = Object.freeze(['unique', 'index', 'needs_transaction']);

/** The parts of `item` that are absent, and those holding a value the Hub does not take (a closed value, a yes or no). */
function partProblems(item, required, base, where) {
  const problems = required.filter((part) => blank(item?.[part])).map((part) => ({ error: 'MISSING_FIELD', path: `${base}.${part}`, ...where }));
  for (const [part, allowed] of Object.entries(CLOSED_VALUES)) {
    const value = item?.[part];
    if (value !== undefined && value !== null && !allowed.includes(value) && !(required.includes(part) && blank(value))) problems.push({ error: 'UNEXPECTED_VALUE', path: `${base}.${part}`, ...where });
  }
  for (const part of YES_NO_PARTS) {
    const value = item?.[part];
    if (value !== undefined && value !== null && typeof value !== 'boolean') problems.push({ error: 'UNEXPECTED_VALUE', path: `${base}.${part}`, ...where });
  }
  return problems;
}

/** HH-1108 — one entity's problems (see `dataModelProblems`). */
function entityProblems(entity, base, names) {
  const inside = nameOf(entity);
  const where = inside === undefined ? {} : { in: inside };
  const problems = [];
  const fieldNames = new Set();
  listOf(entity?.fields).forEach((field, j) => {
    if (!isObject(field)) return problems.push({ error: 'UNEXPECTED_VALUE', path: `${base}.fields.${j}`, ...where });
    problems.push(...partProblems(field, TYPED_FIELD_PARTS, `${base}.fields.${j}`, where));
    if (typeof field.nullable !== 'boolean') problems.push({ error: 'MISSING_FIELD', path: `${base}.fields.${j}.nullable`, ...where });
    const fieldName = nameOf(field);
    if (fieldName !== undefined && fieldNames.has(fieldName)) problems.push({ error: 'DUPLICATE_FIELD', path: `${base}.fields.${j}.name`, field: fieldName, ...where });
    fieldNames.add(fieldName);
  });
  listOf(entity?.relations).forEach((relation, j) => {
    if (!isObject(relation)) return problems.push({ error: 'UNEXPECTED_VALUE', path: `${base}.relations.${j}`, ...where });
    problems.push(...partProblems(relation, RELATION_PARTS, `${base}.relations.${j}`, where));
    if (typeof relation.target === 'string' && relation.target.trim() !== '' && !names.has(relation.target.trim())) {
      problems.push({ error: 'UNKNOWN_ENTITY', path: `${base}.relations.${j}.target`, entity: relation.target, ...where });
    }
    if (typeof relation.field === 'string' && !fieldNames.has(relation.field.trim())) problems.push({ error: 'UNKNOWN_ENTITY_FIELD', path: `${base}.relations.${j}.field`, field: relation.field, ...where });
  });
  if (isObject(entity?.target_mapping)) problems.push(...partProblems(entity.target_mapping, ['strategy'], `${base}.target_mapping`, where));
  return problems;
}

/**
 * HH-1108 — what a version-2 data model needs beyond each value's own limit (the Hub refuses the rest): every field and
 * relation an object with its parts (a field also says whether it is `nullable`), field names unique within their
 * entity, a target mapping with its strategy, every relation pointing to an entity of the model (and its `field`, when
 * named, a field of its own entity), every invariant naming an entity of the model and all its parts; a cardinality,
 * delete action, strategy or kind the Hub does not take, or a yes-or-no part that is not one, is an unexpected value.
 */
function dataModelProblems(analysis) {
  if (analysis.schema_version !== 2) return [];
  const entities = listOf(analysis.data_model?.entities);
  const names = new Set(entities.map(nameOf));
  const problems = entities.flatMap((entity, i) => entityProblems(entity, `data_model.entities.${i}`, names));
  listOf(analysis.data_model?.db_enforced_invariants).forEach((invariant, i) => {
    const base = `data_model.db_enforced_invariants.${i}`;
    problems.push(...partProblems(invariant, INVARIANT_PARTS, base, {}));
    if (typeof invariant?.entity === 'string' && invariant.entity.trim() !== '' && !names.has(invariant.entity.trim())) {
      problems.push({ error: 'UNKNOWN_ENTITY', path: `${base}.entity`, entity: invariant.entity });
    }
  });
  return problems;
}

/** HH-1109 — the parts every transition, permission, job and parity fixture names. */
const TRANSITION_PARTS = Object.freeze(['from', 'to']);
const PERMISSION_PARTS = Object.freeze(['role', 'permission']);
const JOB_PARTS = Object.freeze(['name', 'schedule', 'owner_module', 'description']);
const FIXTURE_PARTS = Object.freeze(['path', 'description']);
const missing = (item, parts, base, where = {}) => parts.filter((part) => blank(item?.[part])).map((part) => ({ error: 'MISSING_FIELD', path: `${base}.${part}`, ...where }));
/** HH-1109 — the optional texts of an entry that are given but empty (the Hub takes a text of at least one character, or none). */
const emptyTexts = (item, parts, base, where = {}) =>
  parts.filter((part) => typeof item?.[part] === 'string' && item[part].trim() === '').map((part) => ({ error: 'UNEXPECTED_VALUE', path: `${base}.${part}`, ...where }));
/** HH-1109 — the entries of a list of texts that are empty. */
const emptyEntries = (items, base, where = {}) => listOf(items).flatMap((item, i) => (typeof item === 'string' && item.trim() === '' ? [{ error: 'UNEXPECTED_VALUE', path: `${base}.${i}`, ...where }] : []));
/**
 * HH-1109 — a path the Hub takes: relative to the legacy codebase, never absolute (`/`, `~`, a drive letter), never
 * with a backslash, a control character, an empty or a `..` segment (the Hub's own rule).
 */
// eslint-disable-next-line no-control-regex -- refusing control characters is the point
const isSafePath = (value) => !/[\u0000-\u001f\u007f]/.test(value) && !value.includes('\\') && !/^[/~]|^[A-Za-z]:/.test(value) && value.split('/').every((segment) => segment !== '' && segment !== '..');
const unsafePaths = (item, parts, base, where = {}) =>
  parts.filter((part) => typeof item?.[part] === 'string' && !isSafePath(item[part])).map((part) => ({ error: 'UNSAFE_PATH', path: `${base}.${part}`, ...where }));

/** HH-1109 — one state machine's problems (see `operationProblems`). */
function stateMachineProblems(machine, base, entities, roles) {
  const where = typeof machine?.entity === 'string' ? { in: machine.entity.trim() } : {};
  const problems = missing(machine, ['entity'], base, where);
  if (listOf(machine?.states).length === 0) problems.push({ error: 'MISSING_FIELD', path: `${base}.states`, ...where });
  const entity = typeof machine?.entity === 'string' && machine.entity.trim() !== '' ? entities.get(machine.entity.trim()) : undefined;
  if (typeof machine?.entity === 'string' && machine.entity.trim() !== '' && entity === undefined) problems.push({ error: 'UNKNOWN_ENTITY', path: `${base}.entity`, entity: machine.entity });
  if (entity !== undefined && typeof machine.field === 'string' && !listOf(entity.fields).some((field) => nameOf(field) === machine.field.trim())) {
    problems.push({ error: 'UNKNOWN_ENTITY_FIELD', path: `${base}.field`, field: machine.field, ...where });
  }
  const states = new Set();
  problems.push(...emptyTexts(machine, ['field'], base, where), ...emptyEntries(machine?.states, `${base}.states`, where), ...unsafePaths(machine, ['evidence_path'], base, where));
  listOf(machine?.states).forEach((state, j) => {
    if (blank(state)) return;
    if (states.has(trimmed(state))) problems.push({ error: 'DUPLICATE_STATE', path: `${base}.states.${j}`, state, ...where });
    states.add(trimmed(state));
  });
  listOf(machine?.transitions).forEach((transition, j) => {
    const at = `${base}.transitions.${j}`;
    problems.push(...missing(transition, TRANSITION_PARTS, at, where), ...emptyTexts(transition, ['actor_role', 'guard'], at, where), ...emptyEntries(transition?.side_effects, `${at}.side_effects`, where));
    for (const end of TRANSITION_PARTS) {
      if (!blank(transition?.[end]) && !states.has(transition[end].trim())) problems.push({ error: 'UNKNOWN_STATE', path: `${at}.${end}`, state: transition[end], ...where });
    }
    if (!blank(transition?.actor_role) && !roles.has(transition.actor_role.trim())) problems.push({ error: 'UNKNOWN_ROLE', path: `${at}.actor_role`, role: transition.actor_role, ...where });
  });
  return problems;
}

/**
 * HH-1109 — what a version-2 analysis' state machines, permissions, jobs and parity fixtures need beyond each value's
 * own limit (the Hub refuses the rest): their parts; a machine's entity an entity of the data model (its field, when
 * named, one of that entity's fields), its states unique, its transitions between them, the role a transition names a
 * role of the permissions; a job saying yes or no to `idempotent`; no optional text given empty; every path a safe
 * relative one. (One machine per entity and field, one entry per permission decision, one job per name and one
 * fixture per path hold already: the merge made each one entry.)
 */
function operationProblems(analysis) {
  if (analysis.schema_version !== 2) return [];
  const entities = new Map(listOf(analysis.data_model?.entities).map((entity) => [nameOf(entity), entity]));
  const permissions = listOf(analysis.permissions);
  const roles = new Set(permissions.map((permission) => trimmed(permission?.role)));
  const machines = listOf(analysis.state_machines);
  const jobs = listOf(analysis.jobs);
  const fixtures = listOf(analysis.parity_fixtures);
  return [
    ...machines.flatMap((machine, i) => stateMachineProblems(machine, `state_machines.${i}`, entities, roles)),
    ...permissions.flatMap((permission, i) => [
      ...missing(permission, PERMISSION_PARTS, `permissions.${i}`),
      ...emptyTexts(permission, ['scope'], `permissions.${i}`),
      ...unsafePaths(permission, ['evidence_path'], `permissions.${i}`),
    ]),
    ...jobs.flatMap((job, i) => [
      ...missing(job, JOB_PARTS, `jobs.${i}`),
      ...(typeof job?.idempotent === 'boolean' ? [] : [{ error: 'MISSING_FIELD', path: `jobs.${i}.idempotent` }]),
      ...unsafePaths(job, ['evidence_path'], `jobs.${i}`),
    ]),
    ...fixtures.flatMap((fixture, i) => [...missing(fixture, FIXTURE_PARTS, `parity_fixtures.${i}`), ...unsafePaths(fixture, ['path'], `parity_fixtures.${i}`)]),
  ];
}

const refusal = (problems) => ({ ok: false, error: problems[0].error, problems: problems.slice(0, MAX_PROBLEMS), problems_total: problems.length });

/** Writes a file whole or not at all. */
function writeWhole(file, contents) {
  mkdirSync(path.dirname(file), { recursive: true });
  const partial = `${file}.${process.pid}.partial`;
  writeFileSync(partial, contents);
  renameSync(partial, file);
}

/** How a file of this size and content travels and what it holds. */
function describe(bytes, analysis) {
  return { bytes: bytes.length, sha256: sha256Of(bytes), counts: countAnalysis(analysis), transport: bytes.length <= INLINE_MAX_BYTES ? 'INLINE' : 'UPLOAD' };
}

/** `merge`: the reports as one analysis file, or the named problems that keep it from being written. */
export function merge(cwd, args, { out = ANALYSIS_FILE, setAside: aside = false } = {}) {
  const file = path.resolve(cwd, out);
  const notSent = path.join(path.dirname(file), NOT_SENT_FILE);
  // A refused merge leaves no earlier analysis behind to be sent in its place.
  const refuse = (answer) => {
    for (const stale of [file, notSent]) if (existsSync(stale) && statSync(stale).isFile()) rmSync(stale, { force: true });
    return answer;
  };
  const files = reportFiles(cwd, args);
  if (files.length === 0) return refuse({ ok: false, error: 'NO_REPORTS', message: 'merge needs at least one report file or a directory of them' });
  const { analysis, merged, notMerged, problems } = mergeReports(files.map((report) => readReport(cwd, report)));
  if (problems.length > 0) return refuse(refusal(problems));
  const shape = analysisShape(analysis);
  const moved = aside ? setAside(analysis, shape) : [];
  const bytes = Buffer.from(`${JSON.stringify(analysis, null, 2)}\n`, 'utf8');
  const over = limitProblems(analysis, shape);
  if (bytes.length > UPLOAD_MAX_BYTES) over.unshift({ error: 'OVER_LIMIT', path: '', limit: UPLOAD_MAX_BYTES, actual: bytes.length, unit: 'bytes' });
  if (over.length === 0) over.push(...unknownModules(analysis), ...missingFields(analysis), ...dataModelProblems(analysis), ...operationProblems(analysis));
  if (over.length > 0) return refuse(refusal(over));
  writeWhole(file, bytes);
  if (moved.length > 0) writeWhole(notSent, `${JSON.stringify(moved, null, 2)}\n`);
  else rmSync(notSent, { force: true });
  return {
    ok: true,
    file: path.relative(cwd, file),
    ...describe(bytes, analysis),
    reports: files.map((f) => path.relative(cwd, f)),
    merged,
    not_merged: notMerged,
    set_aside: moved.map(({ items, ...where }) => ({ ...where, entries: items.length })),
    ...(moved.length > 0 ? { not_sent_file: path.relative(cwd, notSent) } : {}),
  };
}

// --- Counts and compare -----------------------------------------------------

/** The file's bytes and the analysis in it, or the named reason it cannot be read. */
function readAnalysis(cwd, file) {
  if (typeof file !== 'string' || file === '') return { failure: { ok: false, error: 'NO_FILE', message: 'name the analysis file' } };
  let bytes;
  try {
    bytes = readFileSync(path.resolve(cwd, file));
  } catch {
    return { failure: { ok: false, error: 'FILE_NOT_FOUND', ...(file.includes('://') ? {} : { file }) } };
  }
  try {
    const analysis = JSON.parse(bytes.toString('utf8'));
    return isObject(analysis) ? { bytes, analysis } : { failure: { ok: false, error: 'FILE_NOT_AN_ANALYSIS', file } };
  } catch {
    return { failure: { ok: false, error: 'FILE_NOT_AN_ANALYSIS', file } };
  }
}

/** `counts`: what the file holds and how it travels. */
export function counts(cwd, file) {
  const read = readAnalysis(cwd, file);
  return read.failure ?? { ok: true, file, ...describe(read.bytes, read.analysis) };
}

/** `compare`: the file's counts next to the counts the Hub answered. */
export function compare(cwd, file, stdin) {
  const read = readAnalysis(cwd, file);
  if (read.failure) return read.failure;
  let answered;
  try {
    answered = JSON.parse(stdin);
  } catch {
    return { ok: false, error: 'NO_RECEIVED_COUNTS', message: 'compare reads the counts the Hub answered (`received`) as JSON on stdin' };
  }
  const received = [answered?.result?.received, answered?.received, answered].find((candidate) => isObject(candidate) && typeof candidate.modules === 'number');
  if (received === undefined) return { ok: false, error: 'NO_RECEIVED_COUNTS', message: 'compare reads the counts the Hub answered (`received`) as JSON on stdin' };
  const local = countAnalysis(read.analysis);
  const differing = differingCounts(local, received);
  return { ok: differing.length === 0, ...(differing.length === 0 ? {} : { error: 'COUNTS_DIFFER' }), counts_match: differing.length === 0, counts: local, received, differing };
}

// --- Legacy OpenAPI description (HH-1103) ---------------------------------------
// The Hub refuses an OpenAPI file that holds a secret; this looks first, line by line, so nothing secret
// leaves the machine. The Hub's own check reads the file's structure and may find more (a default value of a
// password field, for one) — its problems name the path.

/** The credential shapes the Hub refuses — a copy of its list, kept equal by a parity test on the Hub's side. */
export const CREDENTIAL_SHAPES = Object.freeze([
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}/,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/,
  /\bsk-(?:ant-)?[A-Za-z0-9_-]{20,}/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/,
]);
const ADDRESS_PASSWORD = /\b[a-z][a-z0-9+.-]*:\/\/[^\s/:@"']+:([^\s/@"']+)@/gi;
const SECRET_NAME = /(?:password|passwd|passphrase|secret|token|apikey|privatekey|accesskey|credentials?)$|^(?:authorization|cookie|setcookie)$/;
const PLACEHOLDER =
  /^(?:<[^>]*>|\{\{[^}]*\}\}|\$\{[^}]*\}|\$[A-Za-z_][A-Za-z0-9_]*|%[A-Za-z_][A-Za-z0-9_]*%|[*x.•_-]+|string|redacted|hidden|masked|placeholder|example|sample|changeme|secret|password|token|none|null|your[-_]\S*|\S*(?:\.\.\.|…))$/i;
/** A `key: value` or `"key": "value"` line: the key and the plain value. */
const KEY_VALUE = /^\s*-?\s*["']?([A-Za-z0-9_.-]+)["']?\s*:\s*["']?([^"'\s,]+)["']?\s*,?\s*$/;
export const SECRET_KINDS = Object.freeze({ CREDENTIAL: 'credential', ADDRESS: 'address with a password', VALUE: 'value of a secret field' });

const isPlaceholder = (value) => PLACEHOLDER.test(value.trim());

/** The kind of secret a line holds, or null. */
function secretOnLine(line) {
  if (CREDENTIAL_SHAPES.some((shape) => shape.test(line))) return SECRET_KINDS.CREDENTIAL;
  for (const match of line.matchAll(ADDRESS_PASSWORD)) if (!isPlaceholder(match[1])) return SECRET_KINDS.ADDRESS;
  const pair = KEY_VALUE.exec(line);
  if (pair !== null && SECRET_NAME.test(pair[1].toLowerCase().replace(/[^a-z0-9]/g, '')) && pair[2].length >= 8 && !isPlaceholder(pair[2])) return SECRET_KINDS.VALUE;
  return null;
}

/** Every line of `text` that looks like a secret, as `{ line, kind }` (the first MAX_PROBLEMS), and how many. */
export function findSecretLines(text) {
  const found = [];
  let totalFound = 0;
  text.split(/\r?\n/).forEach((line, i) => {
    const kind = secretOnLine(line);
    if (kind === null) return;
    totalFound += 1;
    if (found.length < MAX_PROBLEMS) found.push({ line: i + 1, kind });
  });
  return { secrets: found, secrets_total: totalFound };
}

/** The OpenAPI file's bytes, format and secrets, or the named reason it cannot be read. */
function readOpenApiFile(cwd, file) {
  if (typeof file !== 'string' || file === '') return { failure: { ok: false, error: 'NO_FILE', message: 'name the OpenAPI file' } };
  let bytes;
  try {
    bytes = readFileSync(path.resolve(cwd, file));
  } catch {
    return { failure: { ok: false, error: 'FILE_NOT_FOUND', ...(file.includes('://') ? {} : { file }) } };
  }
  let text;
  try {
    text = new globalThis.TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return { failure: { ok: false, error: 'FILE_NOT_TEXT', file } };
  }
  let format = 'YAML';
  try {
    JSON.parse(text);
    format = 'JSON';
  } catch {
    // Not JSON: the Hub reads it as YAML.
  }
  return { bytes, format, ...findSecretLines(text) };
}

/** `openapi`: what the OpenAPI file is and whether it may be sent. */
export function openapi(cwd, file) {
  const read = readOpenApiFile(cwd, file);
  if (read.failure) return read.failure;
  const { bytes, format, secrets, secrets_total } = read;
  const about = { file, bytes: bytes.length, sha256: sha256Of(bytes), format };
  if (secrets_total > 0) return { ok: false, error: 'SECRETS_FOUND', ...about, secrets, secrets_total };
  if (bytes.length > UPLOAD_MAX_BYTES) return { ok: false, error: 'OVER_LIMIT', path: '', limit: UPLOAD_MAX_BYTES, actual: bytes.length, unit: 'bytes' };
  return { ok: true, ...about, secrets: [], secrets_total: 0 };
}

// --- Coverage check (HH-1113) -------------------------------------------------
// Before the analysis is sent, `check` compares it, on this machine, with the inventory the legacy system itself
// gives — nothing is read from or sent to the Hub:
//  - the operations of the legacy OpenAPI description (`--openapi-file`): each must be covered by an endpoint of some
//    module, matched exactly as the Hub matches them for API_SPEC (no query, final slash or case; every path
//    parameter one placeholder, a colon right after a name or parameter literal (`{id}:cancel`); with or without a server's base path
//    in front, whose server variables stand for any one segment — a variable the address starts with (`{baseUrl}`)
//    is its scheme and host, no segment). JSON is read whole; YAML without a library — its block mappings, which is how OpenAPI files are
//    written (a file in flow style is OPENAPI_NOT_READ: convert it to JSON);
//  - the shared registry the main agent wrote before any sub-agent started (REGISTRY_FILE, or `--registry`): every
//    module, entity (a legacy table), integration and role it lists — and the screens (routes) and jobs (schedules)
//    when it lists them — must be in the analysis, and the module that owns each must be in it too;
//  - near duplicates: entities or integrations whose names differ only in case, punctuation, a plural or a generic
//    word (`service`, `API`, `client` …) — reported, never merged.
// What BLOCKS the send (`ITEMS_MISSED`): a legacy operation no endpoint covers, a registry item the analysis lacks and
// an item whose owning module it lacks — each would leave the rebuild without a story for it, silently. What only
// WARNS: near duplicates, analysis items the registry does not list, an owner that differs, and an inventory that
// is not there to check against (`notes`). With --accept-missed (the user decided each missed item) the result is ok and
// still lists every missed item.

export const REGISTRY_FILE = path.join(ANALYSIS_DIR, 'registry.json');
const HTTP_METHODS = Object.freeze(['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace']);
export const CHECK_NOTES = Object.freeze({
  NO_OPENAPI: 'NO_OPENAPI',
  NO_REGISTRY: 'NO_REGISTRY',
  ROLES_NOT_CHECKED: 'ROLES_NOT_CHECKED',
  MODULES_NOT_CHECKED: 'MODULES_NOT_CHECKED',
  ENTITIES_NOT_CHECKED: 'ENTITIES_NOT_CHECKED',
  INTEGRATIONS_NOT_CHECKED: 'INTEGRATIONS_NOT_CHECKED',
  SCREENS_NOT_CHECKED: 'SCREENS_NOT_CHECKED',
  JOBS_NOT_CHECKED: 'JOBS_NOT_CHECKED',
});

/**
 * A path as the Hub compares it: no query, no final slash, lower case, every path parameter one placeholder. A `:name`
 * parameter follows anything but a letter, digit, `_`, `}` or `>`; a colon right after a name or a parameter is
 * literal (`/orders/{id}:cancel` keeps `:cancel`, `/flights/:from-:to` has two parameters); `\:` and `::` in a
 * legacy route are that literal colon.
 */
export function comparablePath(value) {
  const bare = String(value).split(/[?#]/)[0].trim().toLowerCase().replace(/\\:|::/g, ':');
  const placeholders = bare.replace(/\{[^}]*\}|<[^>]*>|(?<=^|[^a-z0-9_}>]):[a-z_][a-z0-9_]*/g, '{}').replace(/\/{2,}/g, '/');
  const trimmed = placeholders.replace(/\/+$/, '');
  return trimmed === '' ? '/' : trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
}

const endpointKey = (method, value) => `${String(method).toUpperCase()} ${comparablePath(value)}`;
const escapedRegex = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/**
 * Scheme and host (a server variable allowed in either), or the server variables the address starts with
 * when `/`, `?`, `#` or nothing follows them (`{baseUrl}`, `{baseUrl}/v2`). */
const SCHEME_AND_HOST = /^(?:(?:[a-z][a-z0-9+.-]*|\{[^}/]*\}):\/\/[^/]*|(?:\{[^}/]*\})+(?=[/?#]|$))/i;
/** The path part of a server address (`https://host/api/v1` → `/api/v1`, `{baseUrl}` → none), without a final slash. */
const basePathOf = (url) => url.replace(SCHEME_AND_HOST, '').split(/[?#]/)[0].replace(/\/+$/, '');
const uniqueBasePaths = (urls) => [...new Set(urls.map(basePathOf).filter((p) => p !== ''))];

/** Whether an operation is listed: as it is, or behind a base path whose server variables match any one segment. */
function isCovered(op, basePaths, listed) {
  if (listed.has(endpointKey(op.method, op.path))) return true;
  const tail = comparablePath(op.path) === '/' ? '' : comparablePath(op.path);
  return basePaths.some((base) => {
    const parts = comparablePath(base).split('{}');
    if (parts.length === 1) return listed.has(endpointKey(op.method, `${base}${tail}`));
    const shape = new RegExp(`^${escapedRegex(op.method)} ${parts.map(escapedRegex).join('[^/]+')}${escapedRegex(tail)}$`);
    return [...listed].some((key) => shape.test(key));
  });
}

/** The operations and base paths of a parsed OpenAPI document, or null when it has no `paths` object. */
function jsonOpenApi(doc) {
  if (!isObject(doc) || !isObject(doc.paths)) return null;
  const resolved = (value) => {
    if (!isObject(value) || typeof value.$ref !== 'string' || !value.$ref.startsWith('#/')) return value;
    let node = doc;
    for (const raw of value.$ref.slice(2).split('/')) {
      if (!isObject(node)) return value;
      const key = raw.replaceAll('~1', '/').replaceAll('~0', '~');
      if (!Object.hasOwn(node, key)) return value;
      node = node[key];
    }
    return node ?? value;
  };
  const operations = [];
  for (const [opPath, raw] of Object.entries(doc.paths)) {
    const item = resolved(raw);
    // A reference the check cannot follow (another file, a place the file does not have, a value that is no path
    // item) is never skipped silently.
    if (isObject(raw) && typeof raw.$ref === 'string' && (!isObject(item) || typeof item.$ref === 'string')) return { unreadable: opPath };
    if (!isObject(item)) continue;
    for (const method of HTTP_METHODS) if (isObject(item[method])) operations.push({ method: method.toUpperCase(), path: opPath });
  }
  const urls = Array.isArray(doc.servers)
    ? doc.servers.filter(isObject).flatMap((server) => (typeof server.url === 'string' ? [server.url] : []))
    : typeof doc.basePath === 'string'
      ? [doc.basePath]
      : [];
  return { operations, basePaths: uniqueBasePaths(urls) };
}

/** `key:` or `key: value` — the key plain or quoted, after an optional `- ` of a list entry. */
const YAML_ENTRY = /^( *)((?:- +)*)(?:"((?:[^"\\]|\\.)*)"|'((?:[^']|'')*)'|([^\s#"'{[\]}-][^#]*?|-[^\s#][^#]*?))\s*:(?: +(.*?))?\s*$/;
const yamlScalar = (raw) => {
  // A comment, and an anchor (`&name`) or a tag (`!!map`) in front of a value, are not the value.
  const text = (raw ?? '')
    .replace(/(?:^|\s+)#.*$/, '')
    .replace(/^(?:[&!]\S*\s*)+/, '')
    .trim();
  if (text === '') return null;
  const quoted = /^"((?:[^"\\]|\\.)*)"$|^'((?:[^']|'')*)'$/.exec(text);
  return quoted === null ? text : (quoted[1] ?? quoted[2].replaceAll("''", "'"));
};

/**
 * The keys of a YAML file in block style, each with the keys above it and its value (null for a mapping): enough
 * to find the operations under `paths`, the servers' addresses and `basePath`. A block scalar's lines are skipped.
 */
function yamlEntries(text) {
  const entries = [];
  const stack = [];
  let skipDeeperThan = -1;
  for (const line of text.split(/\r?\n/)) {
    const indent = line.length - line.trimStart().length;
    if (skipDeeperThan >= 0) {
      if (line.trim() === '' || indent > skipDeeperThan) continue;
      skipDeeperThan = -1;
    }
    if (line.trim() === '' || line.trimStart().startsWith('#') || /^(?:---|\.\.\.)\s*$/.test(line)) continue;
    const match = YAML_ENTRY.exec(line);
    if (match === null) continue;
    const [, spaces, dashes, double, single, plain, rawValue] = match;
    const key = double !== undefined ? double.replace(/\\(.)/g, '$1') : single !== undefined ? single.replaceAll("''", "'") : plain.trim();
    // Each `- ` opens a list entry at its own column; the key sits after the last one.
    let column = spaces.length;
    const dashColumns = [];
    for (const dash of dashes.match(/- +/g) ?? []) {
      dashColumns.push(column);
      column += dash.length;
    }
    const first = dashColumns[0] ?? column;
    while (stack.length > 0 && (stack.at(-1).indent > first || (stack.at(-1).indent === first && (dashColumns.length === 0 || stack.at(-1).entry)))) stack.pop();
    for (const dashColumn of dashColumns) stack.push({ indent: dashColumn, key: '-', entry: true });
    const value = yamlScalar(rawValue);
    stack.push({ indent: column, key, entry: false });
    entries.push({ keys: stack.map((s) => s.key), value });
    if (value !== null && /^[|>][-+0-9]*$/.test(value)) skipDeeperThan = column;
  }
  return entries;
}

/** The operations and base paths of an OpenAPI file in block-style YAML, or null when no `paths` key is found. */
function yamlOpenApi(text) {
  const entries = yamlEntries(text);
  if (!entries.some((e) => e.keys.length === 1 && e.keys[0] === 'paths')) return null;
  const under = (prefix) => entries.filter((e) => e.keys.length === prefix.length + 1 && prefix.every((k, i) => e.keys[i] === k));
  // A value written inline (`{ … }`), an alias (`*name`) or a merge (`<<`) is not read further: an operation written
  // so still counts (it exists); a path item or a merge the reader cannot open makes the file OPENAPI_NOT_READ, naming
  // the path — never a partly read file that leaves operations out without a word.
  const isOperation = (e) => HTTP_METHODS.includes(e.keys.at(-1)) && (e.value === null || e.value.startsWith('{') || e.value.startsWith('*'));
  const operations = [];
  const pathEntries = under(['paths']);
  for (const pathEntry of pathEntries) {
    const opPath = pathEntry.keys[1];
    if (pathEntry.value !== null) return { unreadable: opPath };
    let item = under(['paths', opPath]);
    const ref = item.find((e) => e.keys[2] === '$ref');
    if (ref !== undefined && !item.some(isOperation)) {
      if (!ref.value?.startsWith('#/')) return { unreadable: opPath };
      const target = ref.value.slice(2).split('/').map((k) => k.replaceAll('~1', '/').replaceAll('~0', '~'));
      const holder = entries.find((e) => e.keys.length === target.length && target.every((k, i) => e.keys[i] === k));
      if (holder === undefined || holder.value !== null) return { unreadable: opPath };
      item = under(target);
      // A reference to another reference is not followed: said, never dropped.
      if (item.some((e) => e.keys.at(-1) === '$ref') && !item.some(isOperation)) return { unreadable: opPath };
    }
    if (item.some((e) => e.keys.at(-1) === '<<')) return { unreadable: opPath };
    for (const method of HTTP_METHODS) if (item.some((e) => e.keys.at(-1) === method && isOperation(e))) operations.push({ method: method.toUpperCase(), path: opPath });
  }
  const urls = entries.filter((e) => e.keys.length === 3 && e.keys[0] === 'servers' && e.keys[1] === '-' && e.keys[2] === 'url' && e.value !== null).map((e) => e.value);
  const basePath = entries.find((e) => e.keys.length === 1 && e.keys[0] === 'basePath' && e.value !== null);
  return { operations, basePaths: uniqueBasePaths(urls.length > 0 ? urls : basePath === undefined ? [] : [basePath.value]) };
}

/** The operations and base paths of an OpenAPI file's text: JSON, else block-style YAML; null when neither reads. */
export function openApiOperations(text) {
  try {
    return jsonOpenApi(JSON.parse(text));
  } catch {
    return yamlOpenApi(text);
  }
}

/** How the operations of the OpenAPI file are covered by the endpoints of the analysis. */
export function operationCoverage(description, analysis) {
  const listed = new Set(listOf(analysis?.modules).flatMap((m) => listOf(m?.endpoints).filter(isObject).map((e) => endpointKey(e.method ?? '', e.path ?? ''))));
  const uncovered = description.operations.filter((op) => !isCovered(op, description.basePaths, listed));
  return {
    operations: description.operations.length,
    covered: description.operations.length - uncovered.length,
    uncovered_total: uncovered.length,
    uncovered: uncovered.slice(0, MAX_PROBLEMS),
  };
}

// Near duplicates ------------------------------------------------------------

/** Words that say what kind of thing a name is, not which one: `Payment service` and `Payments API` are one name. */
const GENERIC_WORDS = new Set(['service', 'api', 'client', 'integration', 'system', 'server', 'provider', 'connector', 'adapter', 'table', 'entity', 'record', 'model']);
const singular = (word) =>
  word.length > 4 && word.endsWith('ies') ? `${word.slice(0, -3)}y` : word.length > 3 && word.endsWith('s') && !/(?:ss|us|is)$/.test(word) ? word.slice(0, -1) : word;

/** A name as near duplicates compare it: words folded to ASCII lower case, singular, trailing generic words dropped. */
export function looseName(name) {
  const words = String(name)
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w !== '')
    .map(singular);
  while (words.length > 1 && GENERIC_WORDS.has(words.at(-1))) words.pop();
  return words.join('');
}

/** Groups of two or more names of one list that are one name loosely — reported, never merged. */
export function nearDuplicates(analysis) {
  const groups = [];
  const lists = [
    ['entities', listOf(analysis?.data_model?.entities)],
    ['integrations', listOf(analysis?.integrations)],
  ];
  for (const [list, items] of lists) {
    const byKey = new Map();
    for (const item of items) {
      const name = nameOf(item);
      if (name === undefined) continue;
      const key = looseName(name);
      if (key === '') continue;
      byKey.set(key, [...(byKey.get(key) ?? []), item]);
    }
    for (const same of byKey.values()) {
      if (same.length < 2) continue;
      groups.push({
        list,
        names: same.map(nameOf),
        ...(list === 'integrations' ? { kinds: same.map((i) => (typeof i.kind === 'string' ? i.kind : null)) } : {}),
      });
    }
  }
  return groups;
}

// The registry -----------------------------------------------------------------

const REGISTRY_LISTS = Object.freeze(['modules', 'entities', 'integrations', 'screens', 'jobs']);
const exactKey = (name) => String(name).trim().toLowerCase();

/** The registry as lists of named entries and roles, or the path of the first entry it cannot read. */
function readRegistry(value) {
  if (!isObject(value)) return { problem: '' };
  const registry = {};
  for (const list of REGISTRY_LISTS) {
    if (value[list] === undefined) continue;
    if (!Array.isArray(value[list])) return { problem: list };
    const bad = value[list].findIndex((entry) => nameOf(entry) === undefined);
    if (bad >= 0) return { problem: `${list}.${bad}.name` };
    registry[list] = value[list];
  }
  if (value.roles !== undefined) {
    if (!Array.isArray(value.roles)) return { problem: 'roles' };
    const bad = value.roles.findIndex((role) => typeof role !== 'string' || role.trim() === '');
    if (bad >= 0) return { problem: `roles.${bad}` };
    registry.roles = value.roles;
  }
  return { registry };
}

const capped = (items) => items.slice(0, MAX_PROBLEMS);
const textOr = (value) => (typeof value === 'string' && value.trim() !== '' ? value.trim() : null);

/** What the analysis holds under each name the registry can list. */
function analysisNames(analysis) {
  const modules = listOf(analysis?.modules).filter((m) => nameOf(m) !== undefined);
  const screens = modules.flatMap((m) => listOf(m.screens).filter((s) => typeof s === 'string').map((s) => ({ screen: s, module: nameOf(m) })));
  return {
    modules: new Map(modules.map((m) => [exactKey(nameOf(m)), m])),
    entities: new Map(listOf(analysis?.data_model?.entities).filter((e) => nameOf(e) !== undefined).map((e) => [exactKey(nameOf(e)), e])),
    integrations: new Map(listOf(analysis?.integrations).filter((i) => nameOf(i) !== undefined).map((i) => [exactKey(nameOf(i)), i])),
    jobs: new Map(listOf(analysis?.jobs).filter((j) => nameOf(j) !== undefined).map((j) => [exactKey(nameOf(j)), j])),
    screens,
    roles: new Set(listOf(analysis?.permissions).filter(isObject).map((p) => (typeof p.role === 'string' ? exactKey(p.role) : '')).filter((r) => r !== '')),
  };
}

/** A registry entry as the report names it: its name and what the registry says of it. */
function described(list, entry) {
  const extra = { entities: ['legacy_name', 'module'], integrations: ['kind', 'module'], screens: ['route', 'module'], jobs: ['schedule', 'module'], modules: [] }[list];
  return { name: nameOf(entry), ...Object.fromEntries(extra.map((key) => [key, textOr(entry[key])])) };
}

/** The analysis name of a list loosely equal to `name`, when the analysis names it differently. */
function similarName(names, name) {
  const key = looseName(name);
  if (key === '') return undefined;
  for (const item of names.values()) if (looseName(nameOf(item)) === key) return nameOf(item);
  return undefined;
}

/** The routes that name the root of an app, with or without a hash router. */
const ROOT_ROUTES = new Set(['/', '#', '#/', '/#/', '#!/', '/#!/']);

/**
 * A route as compared, or null when it names no path to compare: a hash route (`#/settings`, `/#!/settings`, a bare
 * `#help`) by the path after its `#` (and `!`), an anchor after a path (`/users#top`) kept; a parameter in any
 * spelling (`:id`, `{id}`, `<id>`, `[id]`, `[[...slug]]`) one placeholder and an optional marker (`:id?/edit`)
 * dropped, as the Hub compares paths; a query (`?tab=x`, `?q`) kept, its parameters in one order — `/?tab=x` is
 * another screen than `/`, and a route that is not the root never compares as the root.
 */
function routeKey(route) {
  const text = route.trim().toLowerCase().replace(/\.+$/, '');
  if (ROOT_ROUTES.has(text)) return '/';
  const hash = text.indexOf('#');
  const isHashRoute = hash >= 0 && (hash === 0 || /^[/!]/.test(text.slice(hash + 1)) || text.slice(0, hash) === '/');
  const routed = !isHashRoute ? text.split('#')[0] : `/${text.slice(hash + 1).replace(/^!/, '').replace(/^\/+/, '')}`;
  // An anchor after a path (`/settings#billing`) is part of what names the screen: kept, never dropped.
  const anchor = !isHashRoute && hash >= 0 ? text.slice(hash) : '';
  // A `?` before a path segment or at the end is an optional marker; any other starts the query.
  const queryAt = routed.search(/\?(?=[^/?])/);
  const pathPart = (queryAt < 0 ? routed : routed.slice(0, queryAt)).replace(/\[\[?[^\]]*\]\]?/g, '{}').replaceAll('?', '');
  const query = queryAt < 0 ? '' : routed.slice(queryAt + 1).split('&').sort().join('&');
  const key = comparablePath(pathPart);
  if (key === '/' && query === '' && anchor === '') return null;
  return `${key}${query === '' ? '' : `?${query}`}${anchor}`;
}
const ROUTE_TOKEN = /(?:^|[\s([,;`])((?:\/?#!?)?\/(?:\[\[?[^\]\s]*\]\]?|[^\s)\],;`])*|#!?\/?(?:\[\[?[^\]\s]*\]\]?|[^\s)\],;`])*)/g;
/**
 * A root route (`/`, `#/`) and a bare hash route (`#help`) count only written apart: `(/)`, `[#help]` or `` `/` `` —
 * never a `/` or a `#word` (a channel, a ticket number) inside a sentence.
 */
const isApart = (screen, start, end) => '([`'.includes(screen[start - 1] ?? '') && ')]`'.includes(screen[end] ?? '');
/** The routes a screen's text names (`Booking detail (/bookings/:id)`), each as `routeKey` gives it. */
function screenRoutes(screen) {
  const keys = [];
  for (const match of screen.matchAll(ROUTE_TOKEN)) {
    const start = match.index + match[0].length - match[1].length;
    const key = routeKey(match[1]);
    const needsApart = key === '/' || /^#[^/!]/.test(match[1]);
    if (key === null || (needsApart && !isApart(screen, start, start + match[1].length))) continue;
    keys.push(key);
  }
  return keys;
}
const NOT_CHECKED = Object.freeze({
  modules: CHECK_NOTES.MODULES_NOT_CHECKED,
  entities: CHECK_NOTES.ENTITIES_NOT_CHECKED,
  integrations: CHECK_NOTES.INTEGRATIONS_NOT_CHECKED,
  screens: CHECK_NOTES.SCREENS_NOT_CHECKED,
  jobs: CHECK_NOTES.JOBS_NOT_CHECKED,
});

/** Whether a registry item is held by the module the registry says owns it; the module the analysis gives, when it says one. */
function ownedBy(list, entry, found, ownerModule, owner) {
  if (list === 'entities') return { owned: listOf(ownerModule.entities).some((e) => typeof e === 'string' && exactKey(e) === exactKey(nameOf(entry))), actual: null };
  if (list === 'jobs') return { owned: typeof found.owner_module === 'string' && exactKey(found.owner_module) === exactKey(owner), actual: textOr(found.owner_module) };
  if (list === 'screens') return { owned: exactKey(found.module) === exactKey(owner), actual: found.module };
  return { owned: true, actual: null };
}

/**
 * The registry compared with the analysis: what it lists that the analysis misses, does not own or names apart. A list
 * the registry does not hold is a note (not checked), never a silent pass. An item whose owning module is itself a
 * missing registry module is counted once, with that module.
 */
function registryCoverage(registry, analysis) {
  const names = analysisNames(analysis);
  const missing = {};
  const missingCounts = {};
  const unowned = [];
  const ownerDiffers = [];
  const scheduleDiffers = [];
  const notInRegistry = {};
  const notInRegistryCounts = {};
  const listed = {};
  const notes = [];
  const missingModules = new Set();
  const findScreen = (entry) => {
    const name = exactKey(nameOf(entry));
    const route = textOr(entry.route);
    const wanted = route === null ? null : routeKey(route);
    return names.screens.find((s) => exactKey(s.screen) === name || (wanted !== null && screenRoutes(s.screen).includes(wanted)));
  };
  for (const list of REGISTRY_LISTS) {
    if (registry[list] === undefined || registry[list].length === 0) {
      notes.push(NOT_CHECKED[list]);
      continue;
    }
    listed[list] = registry[list].length;
    const gaps = [];
    for (const entry of registry[list]) {
      const found = list === 'screens' ? findScreen(entry) : names[list].get(exactKey(nameOf(entry)));
      if (found === undefined) {
        const similar = list === 'screens' ? undefined : similarName(names[list], nameOf(entry));
        gaps.push({ ...described(list, entry), ...(similar === undefined ? {} : { similar }) });
        if (list === 'modules') missingModules.add(exactKey(nameOf(entry)));
        continue;
      }
      if (list === 'jobs') {
        const wanted = textOr(entry.schedule);
        const given = textOr(found.schedule);
        if (wanted !== null && (given === null || given.toLowerCase() !== wanted.toLowerCase())) scheduleDiffers.push({ name: nameOf(entry), registry_schedule: wanted, analysis_schedule: given });
      }
      const owner = list === 'modules' ? null : textOr(entry.module);
      if (owner === null) continue;
      const ownerModule = names.modules.get(exactKey(owner));
      if (ownerModule === undefined) {
        if (!missingModules.has(exactKey(owner))) unowned.push({ list, name: nameOf(entry), module: owner });
        continue;
      }
      const { owned, actual } = ownedBy(list, entry, found, ownerModule, owner);
      if (!owned) ownerDiffers.push({ list, name: nameOf(entry), registry_module: owner, analysis_module: actual });
    }
    missing[list] = capped(gaps);
    missingCounts[list] = gaps.length;
    if (list !== 'screens') {
      const known = new Set(registry[list].map((entry) => exactKey(nameOf(entry))));
      const extra = [...names[list].values()].map(nameOf).filter((name) => !known.has(exactKey(name)));
      if (extra.length > 0) {
        notInRegistry[list] = capped(extra);
        notInRegistryCounts[list] = extra.length;
      }
    }
  }
  if (registry.roles === undefined || registry.roles.length === 0 || analysis?.schema_version !== 2) notes.push(CHECK_NOTES.ROLES_NOT_CHECKED);
  else {
    listed.roles = registry.roles.length;
    const gaps = registry.roles.map((role) => role.trim()).filter((role) => !names.roles.has(exactKey(role)));
    missing.roles = capped(gaps);
    missingCounts.roles = gaps.length;
  }
  return {
    listed,
    missing,
    missing_counts: missingCounts,
    unowned: capped(unowned),
    unowned_total: unowned.length,
    owner_differs: capped(ownerDiffers),
    owner_differs_total: ownerDiffers.length,
    schedule_differs: capped(scheduleDiffers),
    schedule_differs_total: scheduleDiffers.length,
    not_in_registry: notInRegistry,
    not_in_registry_counts: notInRegistryCounts,
    notes,
  };
}

// The check ------------------------------------------------------------------

/** A JSON file of this directory, or the named reason it cannot be read. */
function readJsonFile(cwd, file, unreadable) {
  let text;
  try {
    text = readFileSync(path.resolve(cwd, file), 'utf8');
  } catch {
    return { failure: { ok: false, error: 'FILE_NOT_FOUND', file } };
  }
  try {
    return { value: JSON.parse(text) };
  } catch {
    return { failure: { ok: false, error: unreadable, file, path: '' } };
  }
}

/** `check`: the analysis against the legacy OpenAPI file and the registry, and its near duplicates (see above). */
export function check(cwd, file, { openapi: openApiFile, registry: registryFile, acceptMissed = false } = {}) {
  const read = readAnalysis(cwd, file);
  if (read.failure) return read.failure;
  const { analysis } = read;
  const notes = [];

  let openapiResult = null;
  if (typeof openApiFile === 'string' && openApiFile !== '') {
    let text;
    try {
      text = readFileSync(path.resolve(cwd, openApiFile), 'utf8');
    } catch {
      return { ok: false, error: 'FILE_NOT_FOUND', file: openApiFile };
    }
    const description = openApiOperations(text);
    if (description?.unreadable !== undefined) {
      return {
        ok: false,
        error: 'OPENAPI_NOT_READ',
        file: openApiFile,
        path: `paths.${description.unreadable}`,
        message: 'the check cannot follow this path item (written inline, as an alias or with a merge key, or a reference to another file) — convert the file to one JSON file and check again',
      };
    }
    if (description === null || description.operations.length === 0) {
      return {
        ok: false,
        error: 'OPENAPI_NOT_READ',
        file: openApiFile,
        message: 'no operation found under `paths`: the check reads JSON, and YAML written in block style — convert the file to JSON and check again',
      };
    }
    openapiResult = { file: openApiFile, ...operationCoverage(description, analysis) };
  } else notes.push(CHECK_NOTES.NO_OPENAPI);

  let registryResult = null;
  const registryPath = typeof registryFile === 'string' && registryFile !== '' ? registryFile : existsSync(path.resolve(cwd, REGISTRY_FILE)) ? REGISTRY_FILE : null;
  if (registryPath !== null) {
    const json = readJsonFile(cwd, registryPath, 'REGISTRY_NOT_READABLE');
    if (json.failure) return json.failure;
    const { registry, problem } = readRegistry(json.value);
    if (registry === undefined) return { ok: false, error: 'REGISTRY_NOT_READABLE', file: registryPath, path: problem };
    const { notes: registryNotes, ...coverage } = registryCoverage(registry, analysis);
    notes.push(...registryNotes);
    registryResult = { file: registryPath, ...coverage };
  } else notes.push(CHECK_NOTES.NO_REGISTRY);

  const duplicates = nearDuplicates(analysis);
  const missingTotal = registryResult === null ? 0 : Object.values(registryResult.missing_counts).reduce((sum, n) => sum + n, 0);
  const blocking = (openapiResult?.uncovered_total ?? 0) + missingTotal + (registryResult?.unowned_total ?? 0);
  const notListed = registryResult === null ? 0 : Object.values(registryResult.not_in_registry_counts).reduce((sum, n) => sum + n, 0);
  const differs = (registryResult?.owner_differs_total ?? 0) + (registryResult?.schedule_differs_total ?? 0);
  const warnings = duplicates.length + notListed + differs + notes.length;
  const missedStop = blocking > 0 && !acceptMissed;
  return {
    ok: !missedStop,
    ...(missedStop ? { error: 'ITEMS_MISSED' } : {}),
    file,
    blocking,
    warnings,
    accepted_missed: blocking > 0 && acceptMissed ? blocking : 0,
    openapi: openapiResult,
    registry: registryResult,
    near_duplicates: capped(duplicates),
    near_duplicates_total: duplicates.length,
    notes,
  };
}

// --- Upload -----------------------------------------------------------------

const UPLOAD_PATH = /^\/api\/v1\/uploads\/[A-Za-z0-9_-]{43}$/;
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

/** The Hub this directory's pointer names, or null when it names none. */
function pointerHub(cwd) {
  try {
    const line = /^\*\*Hub URL:\*\*\s*(\S+)\s*$/m.exec(readFileSync(path.join(cwd, POINTER_FILE), 'utf8'));
    return line === null ? null : new URL(line[1]);
  } catch {
    return null;
  }
}

/** The link as a URL when the file may be sent to it, or the named reason it may not. */
export function uploadTarget(cwd, link) {
  let url;
  try {
    url = new URL(String(link));
  } catch {
    return { failure: { ok: false, error: 'UPLOAD_LINK_REFUSED', message: 'That is not an upload link: pass the upload_url exactly as project_analysis_upload answered it.' } };
  }
  const secure = url.protocol === 'https:' || (url.protocol === 'http:' && LOOPBACK.has(url.hostname));
  if (!secure || !UPLOAD_PATH.test(url.pathname) || url.username !== '' || url.password !== '') {
    return { failure: { ok: false, error: 'UPLOAD_LINK_REFUSED', message: 'That is not an upload link: pass the upload_url exactly as project_analysis_upload answered it.' } };
  }
  const hub = pointerHub(cwd);
  if (hub === null) {
    return {
      failure: {
        ok: false,
        error: 'UPLOAD_HUB_NOT_NAMED',
        host: url.host,
        message: `The link is on ${url.host}, but ${POINTER_FILE} names no Hub to check it against. Nothing was sent. If ${url.host} is your Hub, write "**Hub URL:** ${url.origin}" in the pointer file and run this again.`,
      },
    };
  }
  if (hub.origin !== url.origin) {
    return {
      failure: {
        ok: false,
        error: 'UPLOAD_LINK_NOT_THIS_HUB',
        host: url.host,
        hub_host: hub.host,
        message: `The link is on ${url.host}, but ${POINTER_FILE} names ${hub.host} as this project's Hub. Nothing was sent. If ${url.host} is your Hub, correct the pointer's Hub URL line and run this again.`,
      },
    };
  }
  return { url };
}

/** What to do after the Hub refused the request, by status. */
const NEXT_BY_STATUS = Object.freeze({
  400: 'The file is not the one declared at begin. Run counts again and begin again with its sha256 and bytes.',
  404: 'The link is unknown, expired or replaced. Begin again and upload with the new link.',
  409: 'This link already took a file. Read the upload with action status; begin again to send another file.',
  413: 'The file is larger than an upload takes.',
  415: 'The Hub did not take the file as JSON or YAML. Update this plugin and run the command again.',
  429: 'Too many uploads from this address. Wait before trying again.',
});

/** What to do when it is not known whether the file arrived. */
const UNCLEAR_NEXT = 'The file may or may not have arrived. Read the upload with action status before anything else.';

/** A message of the Hub or of the network, without the link in it. */
function withoutLink(message, url) {
  const token = url.pathname.split('/').pop();
  return String(message ?? '')
    .replaceAll(url.href, '<upload link>')
    .replaceAll(token, '<upload link>')
    .slice(0, 500);
}

/** What the Hub answered to the file, next to the file's own counts (none for an OpenAPI file). */
function uploadAnswer(status, body, local, url) {
  const data = isObject(body?.data) ? body.data : null;
  if (status !== 200 || data === null) {
    const code = typeof body?.code === 'string' ? body.code : status === 200 ? 'HUB_ANSWER_NOT_READABLE' : `HTTP_${status}`;
    const message = typeof body?.error === 'string' ? withoutLink(body.error, url) : `${url.host} answered ${status} with nothing this script can read.`;
    return { ok: false, error: code, status, message, next: NEXT_BY_STATUS[status] ?? UNCLEAR_NEXT };
  }
  const about = { upload_id: data.upload_id, state: data.state, ...(local === null ? {} : { counts: local }) };
  if (data.state !== 'RECEIVED') {
    return { ok: false, error: 'UPLOAD_REJECTED', ...about, problems: listOf(data.problems), problems_total: data.problems_total ?? listOf(data.problems).length };
  }
  if (local === null) return { ok: true, ...about };
  const differing = differingCounts(local, data.received);
  return { ok: differing.length === 0, ...(differing.length === 0 ? {} : { error: 'COUNTS_DIFFER' }), ...about, received: data.received, counts_match: differing.length === 0, differing };
}

/** `upload`: sends the file to the link and reports what the Hub found. */
export async function upload(cwd, link, file, { sha256: declared, openapi: isOpenApi = false, fetchImpl = globalThis.fetch, timeoutMs = UPLOAD_TIMEOUT_MS } = {}) {
  const target = uploadTarget(cwd, link);
  if (target.failure) return target.failure;
  const read = isOpenApi ? openApiToSend(cwd, file) : readAnalysis(cwd, file);
  if (read.failure) return read.failure;
  const { bytes } = read;
  const sha256 = sha256Of(bytes);
  if (declared !== undefined && declared !== sha256) {
    return { ok: false, error: 'FILE_CHANGED', sha256, message: 'The file is not the one declared at begin (another sha256). Nothing was sent. Run counts again and begin again.' };
  }
  if (bytes.length > UPLOAD_MAX_BYTES) return { ok: false, error: 'OVER_LIMIT', path: '', limit: UPLOAD_MAX_BYTES, actual: bytes.length, unit: 'bytes' };
  let response;
  let body;
  try {
    response = await fetchImpl(target.url, {
      method: 'PUT',
      headers: { 'content-type': read.format === 'YAML' ? 'application/yaml' : 'application/json' },
      body: bytes,
      redirect: 'error',
      signal: globalThis.AbortSignal.timeout(timeoutMs),
    });
    body = await response.json().catch((error) => (error?.name === 'TimeoutError' || error?.name === 'AbortError' ? Promise.reject(error) : null));
  } catch (error) {
    const timedOut = error?.name === 'TimeoutError' || error?.name === 'AbortError';
    const reason = timedOut ? `no answer within ${Math.round(timeoutMs / 1000)} s` : withoutLink(error?.cause?.code ?? error?.cause?.message ?? error?.message, target.url);
    const message = `This shell got no answer from ${target.url.host} (${reason}). ${UNCLEAR_NEXT}`;
    return { ok: false, error: 'HUB_NOT_REACHED', host: target.url.host, timed_out: timedOut, message, next: UNCLEAR_NEXT };
  }
  return { sha256, bytes: bytes.length, ...uploadAnswer(response.status, body, isOpenApi ? null : countAnalysis(read.analysis), target.url) };
}

/** HH-1103 — an OpenAPI file as it is sent: never with a secret in it. */
function openApiToSend(cwd, file) {
  const read = readOpenApiFile(cwd, file);
  if (read.failure) return read;
  if (read.secrets_total > 0) {
    const { secrets, secrets_total } = read;
    return { failure: { ok: false, error: 'SECRETS_FOUND', file, secrets, secrets_total, message: 'The file holds what looks like a secret. Nothing was sent: remove each or write a placeholder such as <token>, then begin again.' } };
  }
  return read;
}

// --- Parts ------------------------------------------------------------------
// The fallback for a shell that cannot reach the Hub: the file travels as the arguments of tool calls.
// A part holds values of the file with their place in it (`at`: a string per object key, a number per
// list position), cut in the order the file is written. Both sides hash a part in ONE form — JSON
// without spaces, keys in the order of the file — so how the model spaces what it types does not matter.

const jsonBytes = (value) => Buffer.byteLength(JSON.stringify(value), 'utf8');

/** The values of `value` in file order, each small enough for a part — or whole when it cannot be divided. */
export function partItems(value, at = [], target = PART_TARGET_BYTES) {
  const children = Array.isArray(value) ? value.map((child, i) => [i, child]) : isObject(value) ? Object.entries(value) : [];
  if (children.length === 0 || jsonBytes({ at, value }) <= target) return [{ at, value }];
  return children.flatMap(([key, child]) => partItems(child, [...at, key], target));
}

/** The items as consecutive parts, each within the target unless it is one item that cannot be divided. */
export function packParts(items, target = PART_TARGET_BYTES) {
  const packed = [];
  let size = 0;
  for (const item of items) {
    const bytes = jsonBytes(item);
    // "[" + items joined by "," + "]"
    if (packed.length === 0 || size + 1 + bytes > target) {
      packed.push([item]);
      size = 2 + bytes;
    } else {
      packed[packed.length - 1].push(item);
      size += 1 + bytes;
    }
  }
  return packed;
}

/** The text a part is hashed as — the same on the Hub's side. */
export const partHashText = (seq, total, items) => `{"seq":${seq},"total":${total},"items":${JSON.stringify(items.map(({ at, value }) => ({ at, value })))}}`;

const partFileName = (seq) => `part-${String(seq).padStart(4, '0')}.json`;
const PART_FILE = /^part-\d{4,}\.json$/;

/**
 * `parts`: the file as numbered part files and a manifest of their hashes. The Hub rebuilds the file
 * from the parts and writes it as this script does (two-space indented JSON and a final newline); a file
 * laid out any other way is first rewritten in that layout — the same content — so both hold the same bytes.
 */
export function parts(cwd, file, { target = PART_TARGET_BYTES } = {}) {
  const read = readAnalysis(cwd, file);
  if (read.failure) return read.failure;
  const full = path.resolve(cwd, file);
  const bytes = Buffer.from(`${JSON.stringify(read.analysis, null, 2)}\n`, 'utf8');
  if (bytes.length > UPLOAD_MAX_BYTES) return { ok: false, error: 'OVER_LIMIT', path: '', limit: UPLOAD_MAX_BYTES, actual: bytes.length, unit: 'bytes' };
  const packed = packParts(partItems(read.analysis, [], target), target);
  if (packed.length > MAX_PARTS) return { ok: false, error: 'OVER_LIMIT', path: '', limit: MAX_PARTS, actual: packed.length, unit: 'parts' };
  const held = packed.reduce((sum, items) => sum + jsonBytes(items), 0);
  if (held > PARTS_MAX_STORED_BYTES) return { ok: false, error: 'OVER_LIMIT', path: '', limit: PARTS_MAX_STORED_BYTES, actual: held, unit: 'bytes', in: 'parts' };
  const oversized = packed.find((items) => jsonBytes(items) > PART_MAX_BYTES);
  if (oversized) return { ok: false, error: 'OVER_LIMIT', path: oversized[0].at.join('.'), limit: PART_MAX_BYTES, actual: jsonBytes(oversized), unit: 'bytes', in: 'part' };
  const rewritten = !bytes.equals(read.bytes);
  if (rewritten) writeWhole(full, bytes);
  const dir = path.join(path.dirname(full), PARTS_DIR);
  mkdirSync(dir, { recursive: true });
  // Parts of an earlier run are parts of another file.
  for (const entry of readdirSync(dir)) if (PART_FILE.test(entry) || entry === PARTS_MANIFEST) rmSync(path.join(dir, entry), { force: true });
  const total = packed.length;
  const listed = packed.map((items, i) => {
    const seq = i + 1;
    const sha256 = sha256Of(Buffer.from(partHashText(seq, total, items), 'utf8'));
    writeWhole(path.join(dir, partFileName(seq)), `${JSON.stringify({ seq, total, sha256, items })}\n`);
    return { seq, file: partFileName(seq), sha256, bytes: jsonBytes(items) };
  });
  const about = describe(bytes, read.analysis);
  writeWhole(path.join(dir, PARTS_MANIFEST), `${JSON.stringify({ file: path.basename(full), sha256: about.sha256, bytes: about.bytes, total, parts: listed }, null, 2)}\n`);
  return {
    ok: true,
    file,
    ...about,
    rewritten,
    total,
    parts_dir: path.relative(cwd, dir),
    manifest: path.relative(cwd, path.join(dir, PARTS_MANIFEST)),
    first_part: path.relative(cwd, path.join(dir, partFileName(1))),
    last_part: path.relative(cwd, path.join(dir, partFileName(total))),
    largest_part_bytes: Math.max(...listed.map((part) => part.bytes)),
  };
}

// --- Command line -----------------------------------------------------------

const VALUE_FLAGS = new Set(['out', 'sha256', 'openapi-file', 'registry']);
export const USAGE =
  'usage: re-analysis.mjs merge [--out <file>] [--set-aside] <report.json | directory>... | counts <file> | compare <file> < received.json | check <file> [--openapi-file <file>] [--registry <file>] [--accept-missed] | openapi <file> | upload <upload_url> <file> [--openapi] [--sha256 <hex>] | parts <file>';

export function parseArgs(argv) {
  const [command, ...rest] = argv;
  const flags = {};
  const positional = [];
  for (let i = 0; i < rest.length; i += 1) {
    if (!rest[i].startsWith('--')) positional.push(rest[i]);
    else if (VALUE_FLAGS.has(rest[i].slice(2))) flags[rest[i].slice(2)] = rest[(i += 1)];
    else flags[rest[i].slice(2)] = true;
  }
  return { command, flags, positional };
}

export async function main(argv, stdin, cwd, deps = {}) {
  const { command, flags, positional } = parseArgs(argv);
  if (command === 'merge') return merge(cwd, positional, { out: typeof flags.out === 'string' ? flags.out : ANALYSIS_FILE, setAside: flags['set-aside'] === true });
  if (command === 'counts') return counts(cwd, positional[0]);
  if (command === 'compare') return compare(cwd, positional[0], stdin);
  if (command === 'openapi') return openapi(cwd, positional[0]);
  if (command === 'check') {
    const named = (flag) => (typeof flags[flag] === 'string' ? flags[flag] : undefined);
    return check(cwd, positional[0], { openapi: named('openapi-file'), registry: named('registry'), acceptMissed: flags['accept-missed'] === true });
  }
  if (command === 'upload') {
    return upload(cwd, positional[0], positional[1], { sha256: typeof flags.sha256 === 'string' ? flags.sha256 : undefined, openapi: flags.openapi === true, ...deps });
  }
  if (command === 'parts') return parts(cwd, positional[0]);
  return { ok: false, error: 'USAGE', message: USAGE };
}

/** Whether this file is the program being run — also when it is reached through a linked folder. */
function isProgram() {
  try {
    return import.meta.url === pathToFileURL(realpathSync(process.argv[1] ?? '')).href;
  } catch {
    return false;
  }
}

if (isProgram()) {
  const result = await main(process.argv.slice(2), process.argv[2] === 'compare' ? readFileSync(0, 'utf8') : '', process.cwd());
  process.stdout.write(`${JSON.stringify(result)}\n`);
  process.exitCode = result.ok ? 0 : 1;
}
