// The Rapid Dev Hub extension for Pi. Pi loads it from the package's `pi.extensions`.
//
//  - On load: adds the `holycode-hub` MCP server to Pi's `mcp.json` when it is missing (HH-596),
//    copies the package's scripts and version into `~/.holycode-hub/pi/` and registers every Hub
//    command as `/holycode-hub:<name>`: the package's rendered commands and the framework cards the
//    Hub delivered (HH-597).
//  - On the first session start: when the Hub still needs a sign-in, offers it (the browser opens
//    at the Hub's /oauth/authorize); in print / JSON mode it names the command instead (HH-596).
//  - On every Hub work_sync / work_claim call: adds `client_kind: "pi"` (HH-597).
//  - On every session start: the session-start banner (git conventions, link state, project rules,
//    a stale AGENTS.md block, the model and its tier) joins the conversation (HH-599); while the
//    Hub's recommended list is missing or a day old it asks for one work_models call (HH-669).
//  - After a successful Hub work_models call: saves the answer as the recommended list (HH-669).
//  - After a successful Hub work_claim / work_progress / work_verify: renews the story worktree's
//    lease, like the Claude Code worktree hook (HH-599).
//  - After a successful Hub work_sync / work_claim: applies its command, guidance and project rule
//    deltas itself and gives the model the result with a one-line summary in their place, so the
//    payload never passes through the model (HH-673).
//  - Before each model request: a message without `content` (Pi's mid-conversation tool message,
//    which Fireworks refuses) is folded back into the standard request form (HH-673).
//  - After the claim's `story-worktree.mjs create`: copies the main checkout's `.pi/mcp.json` and the
//    model fields of `.pi/settings.json` into the new worktree (HH-672).
//  - Effort on the held story (HH-600): Pi's events feed the Claude Code effort engine (human / AI
//    time, steps, token counts per provider/model), and a work_progress / work_verify /
//    work_complete call that leaves the measured effort out is refused once, naming the fields.
//    HH-681: at session start, effort still unsent in this folder (a story completed from another
//    clone or computer) is asked of the model as one quiet work_progress call per story (hidden).
//  - Two tools for the model (HH-601): holycode_subagent (a fresh-context helper run) and
//    holycode_ask (a choice dialog, plain numbered text without a UI).
//  - `/holycode-hub:models`: add, use, test and remove the developer's own models (HH-603); every
//    Hub command stops with one line naming it while no model is set.
//  - `/holycode-hub:login`: signs in again (HH-596), after a confirmation naming the Hub host (HH-672).
//  - The Hub in use (HH-672): the banner names its host and whether the project or the global config
//    sets it; a repository whose last Hub was a non-production one and that now resolves to another
//    gets a loud warning with the fix, and no automatic sign-in for the other Hub.
//  - Background workers (HH-670): holycode_worker_start / _status / _resume / _stop run separate Pi
//    sessions in story worktrees (registry in `~/.holycode-hub/pi/workers/`), a 30-minute stall
//    watchdog, an optional `--worker-timeout <minutes>` hard limit, and a notice in this session when
//    a worker finishes, fails, stalls or needs an answer. A worker itself gets no worker tools.
//  - Switching between Claude Code and Pi (HH-679, HH-680): a session marker for this folder in the
//    repository's git directory (written at session start, refreshed by prompts, turns and tool
//    results, removed at shutdown) and the Hub URL this repository uses; the session start warns
//    when Claude Code works in the same folder or uses another Hub. Nothing of it leaves the machine.
//  - Parallel standing orders (HH-671): holycode_standing_order and the Pi addendum of the
//    execute-work card. The coordinator session claims once; one confirmation starts one worker per
//    group; a worker's passed verify makes this session run complete --scope; the stories the Hub
//    hands out then get workers; a running worker's lease is renewed here before it expires.
//  - Commands and the banner drawn short (HH-690): a `/holycode-hub:<name>` command's card reaches the
//    model as a custom message with exactly the text it had before, and the chat shows only the
//    command as typed; the session banner shows at most two lines (link state and Hub, a warning).
//    Pi's expand toggle (`app.tools.expand`, Ctrl+O) shows the full text of either.
//  - Hub calls drawn as one line (HH-678): a codemode script that calls the Hub, and a Hub tool
//    called directly, show `✓ project_status 160ms` (✗ with the Hub's error code and message) while
//    the row is collapsed; Pi's expand toggle (Ctrl+O) shows the script and its output. Every other
//    tool is drawn exactly as before.
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { COMMAND_MESSAGE_TYPE, sendCommand } from '../src/command-dispatch';
import { commandsToRegister, type PiCommandFile } from '../src/commands';
import { askTool, subagentTool } from '../src/agent-tools';
import { copyIntoClaimedWorktree } from '../src/claim-worktree';
import { afterCompleteEffortNote, claudeToolName, effortGuardReason, forgetSessionModel, recordAssistantUsage, recordEvent, recordRunUsage, sessionStartEffortNote, type AssistantUsage } from '../src/effort';
import { hubCallRenderer } from '../src/hub-call-render';
import { piToolName, tagClientKind } from '../src/hub-calls';
import { applyHubDeltas } from '../src/hub-deltas';
import { ensureHubServer, piAgentDir } from '../src/hub-server';
import { checkSessionHub, hubSource, hubWarning, rememberHub, repositoryKey, resolveHub, signInQuestion, type ResolvedHub } from '../src/hub-identity';
import { needsSignIn, signIn } from '../src/login';
import { NO_MODEL_LINE, runModelsCommand } from '../src/models';
import { readRecommended } from '../src/recommended-models';
import { keepsNativeToolMessages, withContentOnEveryMessage } from '../src/provider-payload';
import { createCoordinator } from '../src/standing-order-setup';
import { standingOrderTool } from '../src/standing-order-tool';
import { modelsListStale, savedTier, saveWorkModelsResult } from '../src/model-tier';
import type { PiApi, PiContext, PiToolCallEvent, PiToolResultEvent } from '../src/pi-types';
import { COMMAND_PREFIX } from '../src/render.mjs';
import { installRuntime, piRuntimeDir } from '../src/runtime';
import { bannerMessageRenderer, commandMessageRenderer } from '../src/message-render';
import { bannerSummary, sessionBanner } from '../src/session-banner';
import type { StandingOrderCoordinator } from '../src/standing-order';
import { WORKER_ENV } from '../src/worker-process';
import { claimLimitOf, WorkerRegistry, workersDir } from '../src/worker-registry';
import { WORKER_TIMEOUT_FLAG, workerTools } from '../src/worker-tools';
import { WorkerManager, type Notify } from '../src/workers';
import { beat, endSession, switchingWarnings } from '../src/tool-switch';
import { applyHook as renewWorktreeLease } from '../scripts/story-worktree.mjs';

/** The custom message type the banner joins the conversation with. */
export const BANNER_TYPE = 'holycode-hub-session';

export const LOGIN_COMMAND = 'holycode-hub:login';
export const MODELS_COMMAND = 'holycode-hub:models';

/** The custom message type the quiet send of unsent effort joins the conversation with, hidden (HH-681). */
export const EFFORT_NOTE_TYPE = 'holycode-hub-effort';

/** The custom message type a worker notice joins the conversation with (HH-670). */
export const WORKER_NOTICE_TYPE = 'holycode-hub-worker';

/** How often the stall watchdog looks at the running workers. */
export const WATCHDOG_INTERVAL_MS = 60_000;

/** The first-session sign-in offer still running, if any (the tests wait on it). */
export let pendingSignInOffer: Promise<void> = Promise.resolve();

/** The package root: this file lives in `<root>/extensions/`. */
export const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** HH-672 — the Hub this session's sign-in reaches (a project entry counts only in a trusted project). */
function sessionHub(ctx: PiContext): ResolvedHub {
  return resolveHub(ctx.cwd, piAgentDir(), ctx.isProjectTrusted?.() ?? true);
}

/** Signs in to `hub`; a finished sign-in makes it this repository's remembered Hub (HH-672). */
async function signInTo(pi: PiApi, ctx: PiContext, hub: ResolvedHub, runtimeDir: string): Promise<void> {
  const result = await signIn(pi, ctx.cwd, hub.scope);
  if (result.ok) rememberHub(runtimeDir, repositoryKey(ctx.cwd), hub.url);
  ctx.ui.notify(result.message, result.ok ? 'info' : 'error');
}

async function offerSignIn(pi: PiApi, ctx: PiContext, hub: ResolvedHub, runtimeDir: string): Promise<void> {
  const listed = await pi.exec('pi', ['mcp', 'list', '--json'], { cwd: ctx.cwd, timeout: 30_000 });
  if (!needsSignIn(listed.stdout)) return;
  if (!ctx.hasUI) {
    ctx.ui.notify(`Rapid Dev Hub at ${hub.host} needs a sign-in: run /holycode-hub:login.`, 'warning');
    return;
  }
  const yes = await ctx.ui.confirm('Rapid Dev Hub', signInQuestion(hub));
  if (!yes) {
    ctx.ui.notify('Sign in any time with /holycode-hub:login.', 'info');
    return;
  }
  await signInTo(pi, ctx, hub, runtimeDir);
}

/**
 * A worker notice (HH-670): a Pi notice in the coordinator session, and a message that joins its
 * conversation once the current turn ends (an idle session keeps it for the next turn).
 */
export function workerNotice(pi: PiApi, context: () => PiContext | undefined): Notify {
  return (message, level) => {
    context()?.ui.notify(message, level);
    pi.sendMessage({ customType: WORKER_NOTICE_TYPE, content: message, display: true }, { deliverAs: 'followUp' });
  };
}

/**
 * HH-673 — applies a Hub work_sync / work_claim result's deltas; returns the result patch the model
 * gets instead (undefined: the result stays as it is).
 */
function applyDeltas(result: PiToolResultEvent, runtimeDir: string, cwd: string): { content: { type: 'text'; text: string }[] } | undefined {
  try {
    const text = applyHubDeltas(result, { runtimeDir, projectRoot: cwd });
    return text === undefined ? undefined : { content: [{ type: 'text', text }] };
  } catch {
    // A result that cannot be read reaches the model unchanged; the Hub call still succeeded.
    return undefined;
  }
}

/** HH-671 — the coordinator follows this session's standing-order claim and each completion it runs. */
function followStandingOrder(coordinator: StandingOrderCoordinator, result: PiToolResultEvent): void {
  try {
    if (result.toolName === piToolName('work_complete')) coordinator.onComplete(result.input, result.content, result.isError === true);
    if (result.toolName === piToolName('work_claim') && result.isError !== true) coordinator.noteClaim(result.input, result.content);
  } catch {
    // A standing order that cannot be read never fails the Hub call it follows.
  }
}

function registerHubCommand(pi: PiApi, command: PiCommandFile): void {
  pi.registerCommand(`${COMMAND_PREFIX}${command.id}`, {
    description: command.description,
    async handler(args, ctx) {
      if (ctx.model === undefined) {
        ctx.ui.notify(NO_MODEL_LINE, 'warning');
        return;
      }
      sendCommand(pi, ctx, command, args);
    },
  });
}

export default function holycodeHub(pi: PiApi): void {
  const added = ensureHubServer(piAgentDir());
  const runtimeDir = piRuntimeDir();
  installRuntime(PACKAGE_ROOT, runtimeDir);
  const isWorker = (process.env[WORKER_ENV] ?? '') !== '';
  // A worker never coordinates a standing order, so it gets the Hub's cards without the Pi addenda.
  const commands = commandsToRegister(path.join(PACKAGE_ROOT, 'commands'), path.join(runtimeDir, 'commands-cache'), !isWorker);
  for (const command of commands) registerHubCommand(pi, command);

  // HH-1094 — a helper's tokens count for the marked run (a reverse-engineer run's sub-agents).
  pi.registerTool(subagentTool({ onUsage: (cwd, message) => recordRunUsage(cwd, piAgentDir(), message as AssistantUsage) }));
  pi.registerTool(askTool());
  pi.registerToolRenderer?.(hubCallRenderer);
  pi.registerMessageRenderer?.(COMMAND_MESSAGE_TYPE, commandMessageRenderer);
  pi.registerMessageRenderer?.(BANNER_TYPE, bannerMessageRenderer);

  const registry = new WorkerRegistry(workersDir(runtimeDir));
  let noticeContext: PiContext | undefined;
  const notify = workerNotice(pi, () => noticeContext);
  const leaseLimit = (): number | null => registry.savedLeaseLimit();
  // The coordinator hears every finished run; it is created right after the manager it drives.
  const manager = new WorkerManager({ registry, notify, onFinish: (record) => coordinator.onWorkerFinished(record), onStall: (record) => coordinator.onWorkerStalled(record) });
  const coordinator = createCoordinator({ pi, manager, notify, commands, context: () => noticeContext, runtimeDir, agentDir: piAgentDir(), commandsDir: path.join(PACKAGE_ROOT, 'commands'), leaseLimit });
  let watchdog: NodeJS.Timeout | undefined;
  if (!isWorker) {
    pi.registerFlag?.(WORKER_TIMEOUT_FLAG, { description: 'Hard limit in minutes for each background worker run (off by default)', type: 'string', default: '' });
    for (const tool of workerTools({ pi, manager, registry, agentDir: piAgentDir() })) pi.registerTool(tool);
    pi.registerTool(standingOrderTool({ pi, coordinator, leaseLimit, recommended: () => readRecommended(runtimeDir, PACKAGE_ROOT) }));
  }

  pi.on('tool_call', (event, ctx) => {
    const call = event as PiToolCallEvent;
    tagClientKind(call);
    const reason = effortGuardReason(ctx.cwd, call.toolName, call.input);
    return reason === null ? undefined : { block: true, reason };
  });

  pi.on('input', (_event, ctx) => {
    beat(ctx.cwd);
    recordEvent(ctx.cwd, { hook_event_name: 'UserPromptSubmit', prompt: '' });
  });
  pi.on('agent_settled', (_event, ctx) => {
    beat(ctx.cwd);
    recordEvent(ctx.cwd, { hook_event_name: 'Stop' });
  });
  pi.on('session_shutdown', (event, ctx) => {
    endSession(ctx.cwd);
    recordEvent(ctx.cwd, { hook_event_name: 'SessionEnd' });
    if ((event as { reason?: string }).reason !== 'quit') return;
    // Pi is closing: its workers' pipes close with it, so stop them cleanly (resumable later).
    if (watchdog !== undefined) clearInterval(watchdog);
    watchdog = undefined;
    manager.shutdown();
  });
  pi.on('ui_prompt_start', (_event, ctx) => recordEvent(ctx.cwd, { hook_event_name: 'PreToolUse', tool_name: 'AskUserQuestion' }));
  pi.on('ui_prompt_end', (_event, ctx) => recordEvent(ctx.cwd, { hook_event_name: 'PostToolUse', tool_name: 'AskUserQuestion' }));
  pi.on('message_end', (event, ctx) => recordAssistantUsage(ctx.cwd, piAgentDir(), (event as { message?: AssistantUsage }).message ?? {}));

  pi.on('before_provider_request', (event, ctx) => {
    if (keepsNativeToolMessages(ctx.model?.baseUrl)) return undefined;
    return withContentOnEveryMessage((event as { payload?: unknown }).payload);
  });

  pi.on('tool_result', (event, ctx) => {
    const original = event as PiToolResultEvent;
    // The deltas are applied first, so every reader below sees the whole result (not Pi's 20 KB cut).
    const patch = applyDeltas(original, runtimeDir, ctx.cwd);
    const result: PiToolResultEvent = patch === undefined ? original : { ...original, content: patch.content };
    beat(ctx.cwd);
    const hookEvent = {
      hook_event_name: 'PostToolUse',
      tool_name: claudeToolName(result.toolName),
      tool_input: result.input,
      tool_response: { content: result.content ?? [] },
      tool_failed: result.isError === true,
    };
    const undelivered = recordEvent(ctx.cwd, hookEvent);
    // HH-700 — effort a work_complete left behind is not recorded; say so, in the engine's own words.
    if (undelivered !== null) ctx.ui.notify(undelivered, 'warning');
    // HH-1082 — a re-claimed story's time from before this claim: one quiet work_progress, asked of the model.
    const lateEffort = afterCompleteEffortNote(ctx.cwd, hookEvent);
    if (lateEffort !== null) pi.sendMessage({ customType: EFFORT_NOTE_TYPE, content: lateEffort, display: false }, { deliverAs: 'followUp' });
    if (!isWorker) followStandingOrder(coordinator, result);
    if (result.isError === true) return undefined;
    try {
      saveWorkModelsResult(runtimeDir, result.toolName, result.content);
    } catch {
      // A list that cannot be written keeps the previous one; the Hub call still succeeded.
    }
    try {
      const limit = result.toolName === piToolName('work_claim') ? claimLimitOf(result.content) : undefined;
      if (limit !== undefined) registry.saveLeaseLimit(limit);
    } catch {
      // The workers fall back to their own cap of 3; the claim still succeeded.
    }
    try {
      renewWorktreeLease(ctx.cwd, { tool_name: result.toolName, tool_input: result.input });
    } catch {
      // A worktree registry that cannot be read never fails the Hub call it follows.
    }
    try {
      copyIntoClaimedWorktree(ctx.cwd, result);
    } catch {
      // HH-672 — a copy that fails leaves the worktree as created; the banner there names its Hub.
    }
    return patch;
  });

  pi.on('session_start', async (event, ctx) => {
    noticeContext = ctx;
    if (!isWorker && watchdog === undefined) {
      watchdog = setInterval(() => {
        manager.sweep();
        coordinator.renewLeases();
        coordinator.fill();
      }, WATCHDOG_INTERVAL_MS);
      watchdog.unref?.();
    }
    const hubCheck = checkSessionHub({ cwd: ctx.cwd, agentDir: piAgentDir(), runtimeDir, trusted: ctx.isProjectTrusted?.() ?? true });
    const bannerInput = {
      hub: hubCheck,
      cwd: ctx.cwd,
      shippedBlock: path.join(PACKAGE_ROOT, 'agents', 'hub-workflow-section.md'),
      model: ctx.model === undefined ? undefined : { provider: ctx.model.provider, id: ctx.model.id },
      tier: ctx.model === undefined ? 'UNKNOWN' : savedTier(runtimeDir, ctx.model.provider, ctx.model.id),
      refreshModels: modelsListStale(runtimeDir),
    };
    const switching = switchingWarnings(ctx.cwd, hubCheck.hub.url);
    const content = [...sessionBanner(bannerInput), ...switching].join('\n');
    pi.sendMessage({ customType: BANNER_TYPE, content, display: true, details: { summary: bannerSummary(bannerInput, switching) } }, { deliverAs: 'nextTurn' });
    // HH-681 — effort still unsent here (e.g. the story was completed from another clone): one quiet
    // work_progress per story, asked of the model in a hidden message; nothing shows unless it fails.
    const effortNote = sessionStartEffortNote(ctx.cwd);
    // HH-593 — the `model` step names only a model this session answered with.
    forgetSessionModel(ctx.cwd);
    if (effortNote !== null) pi.sendMessage({ customType: EFFORT_NOTE_TYPE, content: effortNote, display: false }, { deliverAs: 'nextTurn' });
    if (hubCheck.expected !== undefined) ctx.ui.notify(hubWarning(hubCheck), 'warning');
    if (switching.length > 0) ctx.ui.notify(switching.join('\n'), 'warning');
    if ((event as { reason?: string }).reason !== 'startup') return;
    if (added === 'added') ctx.ui.notify('Rapid Dev Hub server added to Pi. Run /reload if its tools do not appear.', 'info');
    if (added === 'unreadable') {
      ctx.ui.notify('Pi could not read its mcp.json, so the Rapid Dev Hub server was not added. Fix the file, then restart Pi.', 'error');
      return;
    }
    // Not awaited: the session starts at once and the question appears beside it. A slow or
    // missing `pi` binary never stops the session; the command stays available. Never offered for
    // a Hub other than the one this repository last used (HH-672).
    if (hubCheck.expected !== undefined) return;
    pendingSignInOffer = offerSignIn(pi, ctx, hubCheck.hub, runtimeDir).catch(() => undefined);
  });

  pi.registerCommand(MODELS_COMMAND, {
    description: 'Add, use, test or remove your own model (any provider in Pi; keys stay on this machine)',
    async handler(args, ctx) {
      await runModelsCommand(pi, args, ctx, { agentDir: piAgentDir(), runtimeDir, packageRoot: PACKAGE_ROOT });
    },
  });

  pi.registerCommand(LOGIN_COMMAND, {
    description: 'Sign in to Rapid Dev Hub again (password reset, organisation switch, revoked token)',
    async handler(_args, ctx) {
      const hub = sessionHub(ctx);
      if (ctx.hasUI && !(await ctx.ui.confirm('Rapid Dev Hub', signInQuestion(hub)))) {
        ctx.ui.notify('Sign-in cancelled.', 'info');
        return;
      }
      if (!ctx.hasUI) ctx.ui.notify(`Signing in to Rapid Dev Hub at ${hub.host} (from ${hubSource(hub)}).`, 'info');
      await signInTo(pi, ctx, hub, runtimeDir);
    },
  });
}
