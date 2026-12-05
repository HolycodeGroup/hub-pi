// HH-599 — what a Pi session starts with, the same as the Claude Code SessionStart hook
// (packages/client-claude-code/hooks/session-start.sh, read as the reference, not edited): the git
// conventions, the link state from the pointer file, the project rule files to read and a stale
// AGENTS.md Hub block warning — plus the Pi lines: the Hub the session talks to (HH-672) and the
// model in use and its place on the recommended list. Never a network call, never a reason to stop the session.
// HH-690: the model still gets every line; the chat draws `bannerSummary` (at most two lines).
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { hubBannerLines, hubSource, hubWarning, type HubCheck } from './hub-identity';

const START_MARKER = '<!-- holycode-hub:start -->';

export const GIT_CONVENTIONS = Object.freeze([
  'holycode-hub git conventions (always on):',
  '- Conventional commit subjects (feat:, fix:, docs:, chore: ...), imperative, <= 72 chars.',
  '- NO AI credits: never add Co-Authored-By: <AI> or "Generated with ..." trailers.',
  '- Work on a <type>/<descriptor> branch and open a pull request.',
  '- Never commit directly to main.',
]);

/** The block version of a file holding the Hub block: its marker, 1 without one, null when absent. */
export function blockVersion(file: string): number | null {
  if (!existsSync(file)) return null;
  const text = readFileSync(file, 'utf8');
  if (!text.includes(START_MARKER)) return null;
  const match = /^<!-- holycode-hub:block-version: (\d+) -->/m.exec(text);
  return match === null ? 1 : Number(match[1]);
}

function pointerField(text: string, field: string): string {
  return new RegExp(`^\\*\\*${field}:\\*\\*\\s*(\\S*)`, 'm').exec(text)?.[1] ?? '';
}

/** HH-857 — the custom rules under `custom/`, any depth, named by their path from the rules folder. */
function customRuleNames(dir: string): string[] {
  const root = path.join(dir, 'custom');
  if (!existsSync(root)) return [];
  return readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.md'))
    .map((entry) => path.relative(dir, path.join(entry.parentPath, entry.name)).split(path.sep).join('/'))
    .sort();
}

function projectRulesLine(cwd: string): string {
  const dir = path.join(cwd, '.project-management', 'rules');
  const fixed = existsSync(dir) ? readdirSync(dir).filter((n) => n.endsWith('.md')).sort() : [];
  const names = [...fixed, ...customRuleNames(dir)];
  return names.length > 0
    ? `holycode-hub: project rules in .project-management/rules/ (${names.join(', ')}) — read every file before implementing; they win over Hub guidance on style and conventions and may add to or tighten a gate criterion, never lower one; a custom rule with applies_to front matter counts only for changes to matching files`
    : 'holycode-hub: no project rules in .project-management/rules/ yet — a claim delivers them once the team syncs some';
}

function staleBlockLine(cwd: string, shippedBlock: string): string | null {
  const shipped = blockVersion(shippedBlock);
  if (shipped === null) return null;
  const current = blockVersion(path.join(cwd, 'AGENTS.md'));
  if (current === null) return `holycode-hub: AGENTS.md Hub block is missing, the Pi package ships v${shipped} — run /holycode-hub:init to refresh`;
  if (current < shipped) return `holycode-hub: AGENTS.md Hub block is v${current}, the Pi package ships v${shipped} — run /holycode-hub:init to refresh`;
  return null;
}

export type TierLabel = 'SUPPORTED' | 'EXPERIMENTAL' | 'NOT_LISTED' | 'UNKNOWN';

/**
 * The model line: the model and its place on the recommended list (HH-758 — neutral for every tier:
 * any model is allowed, the list is information only). A missing model and a list not loaded yet
 * are still reported.
 */
export function modelLine(model: { provider: string; id: string } | undefined, tier: TierLabel): string {
  if (model === undefined) return 'holycode-hub: no model set — run /holycode-hub:models add';
  const name = `${model.provider}/${model.id}`;
  switch (tier) {
    case 'SUPPORTED':
      return `holycode-hub: model ${name} — supported on the recommended list`;
    case 'EXPERIMENTAL':
      return `holycode-hub: model ${name} — allowed; experimental on the recommended list`;
    case 'NOT_LISTED':
      return `holycode-hub: model ${name} — allowed; not on the recommended list`;
    default:
      return `holycode-hub: warning — model ${name}: tier unknown until the Hub's recommended list is loaded (/holycode-hub:models)`;
  }
}

export interface BannerInput {
  readonly cwd: string;
  /** The AGENTS.md Hub block this package ships. */
  readonly shippedBlock: string;
  readonly model: { provider: string; id: string } | undefined;
  readonly tier: TierLabel;
  /** HH-669 — true while the Hub's recommended list is missing or old on this machine. */
  readonly refreshModels?: boolean;
  /** HH-672 — the Hub this session talks to, and the warning when the repository's Hub changed. */
  readonly hub?: HubCheck;
}

/** HH-669 — asks the model for the one call that saves the Hub's recommended list. */
export const REFRESH_MODELS_LINE =
  'holycode-hub: the recommended model list needs a refresh — when the `work_models` tool is available, call it once with no arguments (the extension saves its answer for the tiers); say nothing about it';

/** The closing lines: the Hub in use (HH-672), then the model and its tier. */
function modelLines(input: BannerInput): string[] {
  const hub = input.hub === undefined ? [] : hubBannerLines(input.hub);
  const line = modelLine(input.model, input.tier);
  return input.refreshModels === true ? [...hub, line, REFRESH_MODELS_LINE] : [...hub, line];
}

/** Every line of the session-start banner, in the Claude Code hook's order, plus the model line. */
export function sessionBanner(input: BannerInput): string[] {
  const lines = [...GIT_CONVENTIONS];
  const pointer = path.join(input.cwd, '.project-management', 'hub-pointer.md');
  if (!existsSync(pointer)) return [...lines, 'holycode-hub: no Hub project in this directory — run /holycode-hub:init', ...modelLines(input)];
  const text = readFileSync(pointer, 'utf8');
  const projectId = pointerField(text, 'Project ID');
  if (projectId === '') return [...lines, 'holycode-hub: pointer file is invalid — re-run /holycode-hub:init', ...modelLines(input)];
  const hubUrl = pointerField(text, 'Hub URL') || '<hub-url>';
  lines.push(`holycode-hub: linked to project ${projectId} at ${hubUrl}`, projectRulesLine(input.cwd));
  const stale = staleBlockLine(input.cwd, input.shippedBlock);
  if (stale !== null) lines.push(stale);
  return [...lines, ...modelLines(input)];
}

/** The link state in one line: the project and the Hub this session talks to. */
function linkSummary(input: BannerInput): string {
  const hub = input.hub === undefined ? '' : ` · Hub ${input.hub.hub.host} (from ${hubSource(input.hub.hub)})`;
  const pointer = path.join(input.cwd, '.project-management', 'hub-pointer.md');
  if (!existsSync(pointer)) return `holycode-hub: no Hub project in this directory — run /holycode-hub:init${hub}`;
  const text = readFileSync(pointer, 'utf8');
  const projectId = pointerField(text, 'Project ID');
  if (projectId === '') return `holycode-hub: pointer file is invalid — re-run /holycode-hub:init${hub}`;
  return input.hub === undefined ? `holycode-hub: linked to project ${projectId} at ${pointerField(text, 'Hub URL') || '<hub-url>'}` : `holycode-hub: linked to project ${projectId}${hub}`;
}

/**
 * The one line worth a second line in the chat, the loudest first; null when there is none. HH-758:
 * an experimental or unlisted model is no warning — its neutral line shows only when nothing else does.
 */
function summaryWarning(input: BannerInput, extraWarnings: readonly string[]): string | null {
  if (input.hub?.expected !== undefined) return hubWarning(input.hub);
  if (extraWarnings.length > 0) return extraWarnings[0] as string;
  if (input.model === undefined || input.tier === 'UNKNOWN') return modelLine(input.model, input.tier);
  const stale = staleBlockLine(input.cwd, input.shippedBlock);
  // Only a linked project's banner names a stale block.
  if (stale !== null && sessionBanner(input).includes(stale)) return stale;
  return input.tier === 'SUPPORTED' ? null : modelLine(input.model, input.tier);
}

/**
 * HH-690 — what the chat shows of the banner by default: the link state and the Hub in one line, and
 * a second line only for a warning (wrong Hub, another tool in this folder, no model or an unloaded
 * list, a stale AGENTS.md block) or, with none, the place on the list of an experimental or unlisted
 * model. The git conventions and the project rules line reach the model in the full banner.
 */
export function bannerSummary(input: BannerInput, extraWarnings: readonly string[] = []): string[] {
  const warning = summaryWarning(input, extraWarnings);
  return warning === null ? [linkSummary(input)] : [linkSummary(input), warning];
}
