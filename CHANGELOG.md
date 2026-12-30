# Changelog — Rapid Dev Hub client for Pi

The Pi package has its own version line and never shares a release with the Claude Code plugin.

## [0.3.10]

### Added

- **`/holycode-hub:adopt-project` reports the suggested stories (HH-1338).** The report ends with how many open stories
  the Hub marked as suggested — work the AI inferred from your code, labelled "Suggested" on the Backlog until the
  project owner accepts it — per kind: unfinished features, missing tests, not built yet and foundation.

## [0.3.9]

### Changed

- **Client: adopt, reverse engineer and plan say what the Hub did for idea zero (HH-1228).** The Pi commands take the same branches as Claude Code: a reverse engineer whose outputs wait for idea zero ends with "Open Discovery → I0 → Start idea zero from the analysis." and publishes nothing; the "already adopted / reverse engineered" refusal, the re-render and per-repository adopt refusals and a plan whose backlog waits for idea zero are shown from the Hub's guidance, and the command stops.

## [0.3.8]

### Changed

- **The verify command asks for complete evidence (HH-1275).** It says that a source change needs a passing test, every
  changed source file a coverage row or a declared reason, and the criteria table one row per acceptance criterion.

## [0.3.7]

### Added

- **Re-render a reverse-engineered project's documents (HH-1159).** `/holycode-hub:reverse-engineer --rerender` renders the project's documents again from the analysis the Hub kept, from a new analysis when a path to the legacy code follows, and API_SPEC from a legacy OpenAPI file with `--openapi-file <file>` — the backlog and the questions stay as they are. It reports per document the sections updated, added, held as a proposal and kept, with the link where an Owner reviews each proposal, following the Hub's new `reverse-engineering-rerender` checklist; the command stays within its 8 KB budget.

### Fixed

- **The coverage check before a reverse-engineer send matches legacy OpenAPI operations correctly (HH-1160).** A server address that is only a variable (`{baseUrl}`) no longer adds a path segment that matched anything, and an action suffix such as `/orders/{id}:cancel` must match an endpoint with the same suffix — the same rules the Hub uses for API_SPEC coverage.

### Security

- **The commands relay a credential refusal (HH-1171, HH-1174).** Every command whose Hub call can refuse text holding
  a credential shows the Hub's message as it is — field and line — and tells you to remove the secret rather than
  reword it; the sync command also explains a refused rule that names a person (remove it from the local file, or
  rename the file, and sync again).
- **`/holycode-hub:models add` asks before it keeps a key in a file (HH-1179).** When no system keychain takes the key (common on headless Linux and WSL), Pi asks whether to keep it in `~/.pi/agent/auth.json` (readable by you only) or store nothing, and says how to make the keychain work on your platform (for example install `secret-tool` and run a Secret Service such as gnome-keyring). A run without a dialog stores nothing. The developer guide now lists where model keys and the Hub sign-in token are stored.
- **Repository addresses no longer carry a personal SSH login (HH-1181).** The pointer script keeps an address's SSH
  user only when it is the generic `git`; any other user (a personal login on a self-hosted server) is dropped before
  the address is sent to the Hub — `jdoe@host:team/app.git` is sent as `ssh://host/team/app.git`. Finding this
  checkout among the project's repositories is unchanged.

## [0.3.6]

### Added

- **`/holycode-hub:init` says who sees a new project (HH-1162).** After it creates a project, it prints that at first only you (and your organisation's admins) see it, with the address of the project's Settings → Users where its people are added; never after a join.

## [0.3.5]

### Added

- **Reverse engineer compares sent with received (HH-1088).** `/holycode-hub:reverse-engineer` counts the analysis before sending it, shows the counts next to the ones the Hub answers in `received`, names any difference, and shows each owed document with the reason the Hub gives.
- **Legacy sources to read first and a module sizing rubric (HH-1093).** `/holycode-hub:reverse-engineer` asks the Hub for the new `reverse-engineering-sources` checklist together with the `reverse-engineering` one in its single guidance question: which legacy sources to read first (API descriptions, permission matrices, enum files, migrations, tests, requirement documents, fixtures) and one fixed rule for sizing each module.
- **The real token usage of a reverse-engineer run (HH-1094).** `/holycode-hub:reverse-engineer` marks the run's start with `scripts/effort-capture.mjs run-mark` and sends `run-usage --since` that marker as `model_usage`: the tokens per provider/model of the session and of every `holycode_subagent` helper since the mark, counts only — a helper's tokens never count for a claimed story.
- **Reverse engineer sends the analysis in parts when the terminal cannot reach the Hub (HH-1100).** When the upload of `/holycode-hub:reverse-engineer` cannot reach the Hub and the Hub has not received the file, the script's new `parts` command cuts `analysis.json` into numbered, hash-checked part files and the command sends each part as a tool call; the Hub puts them back together into the same file a direct upload delivers. A changed part is refused naming its number; the same part sent again changes nothing.
- **Reverse engineer sends analysis version 2 (HH-1101).** `/holycode-hub:reverse-engineer` now sends each business rule with its kind (legacy rule, decided by your answer, or data migration) and the legacy code that enforces it, your answers as decisions apart from the legacy rules, and optionally each module's own cut into stories. `scripts/re-analysis.mjs` merges, limits and counts the new fields — a module's slice positions follow it when two reports describe the same module — and the result says which modules the Hub cut itself and why.
- **Reverse engineer sends the legacy OpenAPI file and reports what the analysis misses (HH-1103).** When the legacy code holds an OpenAPI or Swagger description, `/holycode-hub:reverse-engineer` looks at it for secrets first with the script's new `openapi` command (each line by number and kind, never the value; nothing is sent while one is left), uploads it with `upload --openapi` and names it with `openapi_ref` on the run, so the Hub writes the API specification from it; the command then lists the operations no endpoint of the analysis names.
- **Reverse engineer builds and sends the analysis as a file (HH-1104).** `/holycode-hub:reverse-engineer` no longer has the model retype the analysis. Every analysis pass writes a report file under `.project-management/reverse-engineer/reports/`; the new script `scripts/re-analysis.mjs` merges them into `.project-management/reverse-engineer/analysis.json` (kept on your machine), counts the file as the Hub counts it, sends a file over about 60 KB to the Hub over a one-time link and compares what the Hub received with what the file holds. A value over a limit is a named error giving its path; nothing is shortened.
- **Reverse engineer sends questions with context, options and spec divergences (HH-1106).** `/holycode-hub:reverse-engineer` now sends every open question with its context, the places in the old system it comes from and, when the choices are clear, up to six answers — up to 300 questions — and reports where the old code and its own documents disagree, so the Hub opens a question for each. `scripts/re-analysis.mjs` merges, limits and counts the new fields and names a question without context before anything is sent.
- **Reverse engineer sends acceptance criteria from the legacy tests and requirements (HH-1107).** `/holycode-hub:reverse-engineer` now records, per module, what the old system's tests and requirement documents prove — given, when, then, with the test or document it comes from — so the Hub puts each on the story that rebuilds it. `scripts/re-analysis.mjs` merges, limits and counts them and names a criterion without its source before anything is sent.
- **Reverse engineer sends a typed data model and what the legacy database enforces (HH-1108).** `/holycode-hub:reverse-engineer` now records each entity's fields with their type, nullability, values, uniqueness, index and default, its relations with their target, cardinality and delete behaviour, how it is kept in the target store, and every trigger, row-level security policy, check or unique constraint and database function of the legacy database with how the rebuild keeps it. `scripts/re-analysis.mjs` merges, limits and counts them and names a relation or invariant of an unknown entity, a field named twice or a missing part before anything is sent.
- **Reverse engineer sends state machines, permissions, background jobs and parity fixtures (HH-1109).** `/holycode-hub:reverse-engineer` now records the states each entity moves through and every transition between them, one entry per permission decision, every scheduled job or queue consumer with the module that owns it, and the paths of the legacy fixtures and seed files that prove the rebuild behaves the same — never their contents. `scripts/re-analysis.mjs` merges, limits and counts them and names a transition to an unknown state, a role no permission names, a job of an unknown module, a path outside the codebase or a value two reports give one entry differently before anything is sent; the same entry from several reports is made one.
- **One brief for every reverse-engineer sub-agent (HH-1111).** `/holycode-hub:reverse-engineer` asks the Hub for the new `reverse-engineering-briefing` checklist before it hands modules to sub-agents, writes the shared registry of names first (`.project-management/reverse-engineer/registry.json`) and briefs each sub-agent with the shipped agent file `agents/reverse-engineer-analyst.md`, so every report uses the same names, sizes and version-2 shape.
- **A coverage check before a reverse-engineer analysis is sent (HH-1113).** `/holycode-hub:reverse-engineer` runs `scripts/re-analysis.mjs check` before the confirmation, on this machine only: legacy OpenAPI operations no endpoint covers and registry modules, tables, integrations, roles, screen routes and scheduled jobs the analysis misses stop the send until added or decided; near-duplicate entity and integration names are listed, never merged.

### Changed

- **Reverse engineer summary names the story split (HH-1090).** Before you confirm, `/holycode-hub:reverse-engineer` now says that each module becomes one epic whose stories hold at most 8 business rules, 8 endpoints and 4 screens, so a larger module becomes several stories.
- **`/holycode-hub:init` lists projects as a text list filtered by the directory name, and creates from free text (HH-1096).** With no argument the command shows the organisation's projects as a plain text list, the ones whose name shares a word with this directory's name first, instead of a numbered picker; reply with a name or id to join, `all` to list every project received, or `new` to create. Creating asks name, type and stack in one free-text question with defaults — the directory name, a type read from the repository's contents and the stack detected from its manifest files — that `ok` accepts; a reply naming no project searches the list.
- **`/holycode-hub:init` writes the Hub address the Hub returns (HH-1097).** The pointer's `**Hub URL:**` line takes `hub_url` from `work_organisations`, falls back to the connected server's address only when the Hub has none, and, re-run on a linked directory, a placeholder left in its pointer is filled or an address that differs from the Hub's is corrected, naming the old and the new one.
- **Init says how to record a repository without a remote (HH-1098).** `/holycode-hub:init` in a checkout with no `origin` remote (or not yet a git repository) keeps the link and prints the exact git steps to add one, then `/holycode-hub:sync-commands`, which records the repository on the project after one yes/no — init never has to run again.
- **The reverse-engineer and init commands are lean again (HH-1155).** `/holycode-hub:reverse-engineer` holds steps, script and tool calls only (about 8 KB, was 40 KB) and asks the Hub for the new `reverse-engineering-merge` and `reverse-engineering-send` checklists in one question before the merge; the shipped `reverse-engineer-analyst` agent file only follows the briefing in its prompt; `/holycode-hub:init` says its steps in fewer words. A test now fails any Pi command or agent file over its size budget or holding method.

### Fixed

- **Reverse engineer never shortens the analysis silently (HH-1087).** `/holycode-hub:reverse-engineer` no longer lets a large analysis be condensed to fit its one call: when the analysis is over a limit it lists, before the confirmation, what cannot be sent and the project document each item is published in instead, publishes them after the run, and says why a document the Hub just wrote (the PRD) is still listed as owed.

## [0.3.4]

### Changed

- **Code Review findings become stories (HH-1025).** The new `/holycode-hub:code-review-stories` command turns chosen Code Review findings into stories on the Hub, drafting one story per finding. `/holycode-hub:code-review-tickets` keeps working as its old name, with the same steps.
- **Export tells an external owner it holds the documents only (HH-1029).** When the Hub answers
  `contents: DOCUMENTS_ONLY`, `/holycode-hub:export` says the organisation is an external one and the
  artifact files (scope, technologies, constraints, project rules) go to internal Holycode
  organisations only.
- **Names replaced are reported (HH-1043).** add-scope, add-bug, process-client-docs, publish-doc,
  resolve-questions and generate-api-docs read the saved text back when the Hub answers `anonymized`
  above 0 — the number of personal names, emails and phone numbers it replaced with role labels — and
  fix any sentence the replacement made unclear, using role labels.

### Fixed

- **A story claimed again after its lease ran out can be verified and completed (HH-1082).** The effort guard no longer asks for time measured before the current claim, which the Hub refuses on verify and complete; that time is sent with one hidden progress call right after the completion. The guard's one-time reminder now holds per call and story.

## [0.3.3]

### Fixed

- **Developers update existing stories from client documents (HH-1023).** `process-client-docs` reads the stored description and acceptance criteria of each matching story with `project_stories_text` (now open to developers) and offers the update from that text; `add-scope edit` reads the current text before rewriting it; neither ever overwrites a description it could not read. `assign-repositories` reads the text as a developer too.

## [0.3.2]

### Changed

- **Pi: the session start names your model's place on the recommended list without a warning (HH-758).** An experimental or unlisted model now gets one plain line ("allowed; experimental on the recommended list", "allowed; not on the recommended list") instead of a "not measured" warning; no model set, or a list not loaded yet, is still reported. The Certified tier is withdrawn: the list has Supported and Experimental only, and a list saved from an older Hub that still says Certified reads as Supported, so the session starts without an error. The bundled copy of the list carries the new notes and version.

## [0.3.1]

### Added

- **Adopt and reverse engineer send the product understanding (HH-844).** When the Hub's result asks for it, `/holycode-hub:adopt-project` and `/holycode-hub:reverse-engineer` collect the product data by the `product-understanding` guidance and send it with `project_product_understanding`, as in the Claude Code client; the project's stories can be claimed once it is sent.
- **Protected-text refusals point at the words to change (HH-869).** The plan, add-scope, add-bug, publish-doc and code-review-tickets commands show the Hub's message, which names the field, the line and the columns of the text it cannot store, and reword only that part.

## [0.3.0]

### Added

- **Custom rules (HH-857).** The Pi client writes the team's custom rules under `.project-management/rules/custom/` (subfolders included), lists them in the session banner, and its claim declares that it can hold them.
- **Deleted project rules (HH-860).** The extension deletes the rule files a teammate deleted on the Hub (never one with an unsynced local edit) and reports them in its summary; the sync card sends deleted and renamed rules and explains the 409 for a rule deleted on the Hub.
- **Front matter for custom rules (HH-861).** The session banner and the claim, verify and sync cards tell the agent to apply a custom rule with `applies_to` only to changes touching matching files, to treat `level: must` as binding and `level: should` as a recommendation, and explain a refused front matter or an unknown repository at sync.
- **Rules at verify (HH-862).** The verify card assembles the advisory `project_rules` declaration — rules read and applied, `must` rules followed, and each one not followed with the reason — from `.project-management/rules/`.
- **Rules from your code (HH-863).** New command `/holycode-hub:extract-patterns`: proposes project rules from the conventions that repeat in your repository, scanned locally, each with its evidence files; the ones you confirm are written to `.project-management/rules/custom/` and synced.

### Changed

- **Project rules never lower a gate (HH-858).** The session banner, the claim and verify cards and the AGENTS.md block say that project rules win over Hub guidance on style and conventions and may tighten, never lower, a gate criterion.
- **Project rules in parts (HH-865).** The extension also applies the rule part of each `work_rules` result and its summary says when more rules are waiting; the claim card then calls `work_rules` again until the last part has landed.
- **Command cards and guidance in parts (HH-866).** The extension applies the card and guidance parts of each `work_sync` result and its summary says when more cards or more guidance are waiting; the claim card and `/holycode-hub:sync-commands` then call `work_sync` again until the last part has landed, at most ten times.

## [0.2.11]

### Changed

- **Model keys in the OS keychain (HH-609).** `/holycode-hub:models add` asks for a provider's API key in a hidden prompt and stores it in the macOS Keychain, the Windows Credential Manager or the Linux Secret Service; Pi's `auth.json` keeps only the command that reads it, and Pi reads the key from the keychain at start. Where no keychain works, the key goes to Pi's credential file with one warning line. `/holycode-hub:models remove` deletes the key from the keychain and from Pi's file.

## [0.2.10]

### Changed

- **Adopt and reverse engineer publish every owed document (HH-839).** `/holycode-hub:adopt-project` and `/holycode-hub:reverse-engineer` now finish by writing and publishing each document their result lists in `documents_owed`. They are done only when nothing is owed. `/holycode-hub:publish-doc` names the documents the project still owes.

## [0.2.9]

### Added

- **A story from an idea shows its epics specification at claim and records documentation deviations at completion (HH-829).** The claim command renders the parts of the idea's approved epics specification the Hub serves for the story (its epic, rules, acceptance criteria, changes to existing epics, the documents it changes and the link to the whole specification) and the rule "D4 leads, code decides"; the complete command records each place a document follows the code instead of the specification with `work_doc_deviation` before completing.

## [0.2.8]

- Rebuilt the package; no entry describes a change.

## [0.2.7]

### Added

- **Pi: plan runs record the model used (HH-593).** The reverse-engineer and adopt-project commands send the model of the Pi session — any provider — as `model_usage`, so the Hub records which model produced the plan. A new `effort-capture.mjs model` step names the model the session last answered with (only its id, never message text), also when no story is claimed. The heavy commands' model advice comes from the Hub guidance they already fetch, in provider-neutral words.
- **Acceptance against the Claude Code plugin (HH-605).** A parity table (`docs/PI-CLIENT-PARITY.md`) lists every command and hook of the Claude Code plugin as working on Pi, working through Pi's own mechanism, or a known gap with its reason, and names the test for each; a test keeps it complete. New tests prove a Claude Code developer and a Pi developer can work on one project at the same time without conflicting over the Hub pointer, the `AGENTS.md` block, the project rules or the story worktrees.

### Fixed

- **Pi: a completed story says when its measured effort was not recorded (HH-700).** After a `work_complete` that left measured time segments or token counts behind, Pi now shows the same warning as Claude Code ("… was completed without …; the Hub accepts them only up to completion, so they are not recorded."), worded by the shared effort engine. A completion that carried everything, or a failed one, shows nothing.

## [0.2.6]

### Fixed

- **Commands and the session banner are short in the chat (HH-690).** Running a `/holycode-hub:<name>` command now shows one line — the command as typed, e.g. `/holycode-hub:status summary` — instead of the whole command card; the model still receives exactly the same card text, a command run while Pi is busy still runs as a follow-up, and `Ctrl+O` expands the line to the full card. The session-start banner shows at most two lines — the linked project and the Hub, plus a warning when there is one (wrong Hub, Claude Code in the same folder, the model's tier, a stale AGENTS.md block); the git conventions and the project rules still reach the model, and `Ctrl+O` shows the full banner.

## [0.2.5]

### Added

- **Verify sends how long the tests took (HH-682).** `/holycode-hub:verify` now adds
  `evidence.timing` to its one `work_verify` call: the local gate's wall time per suite, the pull
  request's latest finished CI run with each job and shard (read with `gh`, only when the branch has a
  pull request) and the 10 slowest test files from the runners' JSON reports — whole milliseconds and
  relative file paths only, never test code or output. Optional: a Hub without it still verifies.
- **The claim shows a speed-up task with Accept / Defer (HH-684).** When the Hub hands a claim the
  repository's speed-up task (its tests are slow), `/holycode-hub:claim` shows it in one line — apart
  from the story's acceptance criteria — and asks Accept into this story or Defer to the next claim in a
  selection dialog, sending the answer with one `work_progress` call; a task deferred 3 times shows the
  Hub's question with the link to the project's Effort tab, where its story is created.
  `/holycode-hub:verify` adds `evidence.speed_up.reason` when an accepted task's new run still fails
  its rule.

### Changed

- **Each Hub call is one collapsed line (HH-678).** A Hub tool call made through `codemode` now shows as one line — `✓ project_status 160ms`, or `✗` with the Hub's error code and message — instead of the script and a wall of escaped JSON; `Ctrl+O` expands it to the full script and output and collapses it again. Every command that calls a Hub tool tells its script to print only the fields the step reports (`/holycode-hub:status` prints the ready stories and the summary line). Other tools look exactly as before.

## [0.2.4]

### Added

- **A warning when Pi and Claude Code work in the same folder (HH-679).** Each Pi session keeps a small
  marker for its folder in the repository's git directory (tool, process id, host, start and heartbeat
  times — no prompt text, code or credential, never sent to the Hub), written at session start,
  refreshed by prompts, turns and tool results and removed at shutdown. A session start in a folder
  where a live Claude Code session works says so in the banner and as a notice, and
  `/holycode-hub:claim` of a story whose worktree Claude Code works in shows the warning and asks
  Continue anyway / Stop — before anything is claimed when a story key is given (Stop then ends the
  command with no Hub call and nothing changed); a standing order names the story in a warning notice
  before its worker starts there. Markers of a stopped process, older
  than 10 minutes or from another machine are ignored and replaced. The effort buffer shared with
  Claude Code is written through a temp file and a rename.
- **A warning when Pi and Claude Code use different Hubs for one repository (HH-680).** The session
  start records the Hub URL Pi resolves for the repository (`<git dir>/holycode-hub/hub.json` — URL,
  tool and time only, never a token, never sent to the Hub) and, when Claude Code last recorded another
  Hub there, says which tool uses which Hub, that claims made in one are not visible in the other, and
  the fix for each tool (`.pi/mcp.json` or `pi mcp add -l holycode-hub --url …`; the Claude Code
  plugin's holycode-hub server URL). A record older than 30 days is ignored.

### Fixed

- **Effort measured in Pi in a second clone or on another computer is no longer lost (HH-681).** When a
  story's lease runs out in this folder's effort buffer (for example because the story was completed
  from another clone), its measured time and token counts are kept for 7 days, and each session start
  asks the model, in a hidden message, for one quiet `work_progress` call per story with pending effort.
  The Hub accepts it from the person who completed the story for 7 days and never counts the same time
  twice; a refusal drops that story's effort from the buffer quietly.

## [0.2.3]

### Fixed

- **The session names the Hub it talks to, and warns when a staging override is lost (HH-672).** Every
  session start shows the Hub host and whether the project's `.pi/mcp.json` or the global Pi config sets
  it; `/holycode-hub:login` and the first-run sign-in name the host before the browser opens. The last
  Hub URL is remembered per repository in `~/.holycode-hub/pi/last-hub.json` (the URL only). A repository
  that last used a non-production Hub and now resolves to another one gets a loud warning with the fix —
  restore `.pi/mcp.json`, or `pi mcp add -l holycode-hub --url <last url>` — and no sign-in offer for the
  other Hub. After `/holycode-hub:claim` creates the story worktree, the extension copies `.pi/mcp.json` and
  only the model fields of `.pi/settings.json` into it, and the docs recommend keeping `.pi/` out of commits via
  `.git/info/exclude`.
- **Sync and claim no longer break on Fireworks with 400 "missing field `content`" (HH-673).** The extension now applies the command cards, guidance and project rule files a `work_sync` / `work_claim` result carries itself and gives the model one summary line per delta (`applied by the extension: written 7, …`), so the payload never passes through the model; `/holycode-hub:sync-commands`, `/holycode-hub:claim` and `/holycode-hub:update` report that summary instead of piping JSON into a script. Unsynced local edits of project rules are still never overwritten. Before each model request the extension also folds the content-less message Pi sends for a tool added mid-session (Kimi K3.1 Pro on Fireworks after a `/reload`) back into the request's tool list, which Fireworks refused.

## [0.2.2]

### Added

- **Background workers (HH-670).** Four new tools — `holycode_worker_start`, `holycode_worker_status`,
  `holycode_worker_resume` and `holycode_worker_stop` — run separate Pi sessions in story worktrees,
  with the Hub tools available, without blocking your session. Workers are tracked in
  `~/.holycode-hub/pi/workers/` (`RUNNING`, `NEEDS_INPUT`, `STALLED`, `DONE`, `FAILED`, `STOPPED`;
  output in `<key>.log`), show a notice when they finish, fail, stall or need an answer, and resume
  their saved session with your answer. At most 3 run at once, never more than the lease's
  concurrent limit; a worker that would reach another Hub than your session is refused.
- **No fixed time limit for helpers (HH-670).** Workers and `holycode_subagent` have no fixed time
  limit any more: one quiet for 30 minutes is reported as stalled and never killed.
  `pi --worker-timeout <minutes>` sets an optional hard limit for workers.
- **Parallel standing orders (HH-671).** `/holycode-hub:execute-work phase|epic <name>` (or several
  story keys) now runs the handed-out stories in parallel through background workers: your session
  claims once, groups the stories per the `parallel-worktrees` guidance and, after one confirmation
  (stories, worker model, workers at once, a rough token estimate), starts one worker per group — at
  most 3, never more than the lease's limit; `--parallel=N` and `--sequential` keep their meaning.
  Workers implement, open a PR and verify; when a verify passed your session runs `complete --scope`,
  queues what the Hub hands out and starts workers for it. Each worker gets its own port range
  (`HUB_WORKER_PORT_BASE`). New tool `holycode_standing_order` (`start`, `status`, `retry`,
  `release`); `--worker-model <provider/model>` runs the workers on another allowed model.

## [0.2.1]

- `/holycode-hub:models use <model> --project` now switches the model for this session as well as
  storing it as the project default; before, only the project default changed and the session kept
  the old model.
- `use` and `test` accept a short model id: `use kimi-k3p1-pro` picks
  `fireworks/accounts/fireworks/models/kimi-k3p1-pro` when it is the only usable model with that
  id. When several match, the answer lists them so you can name one as `provider/model`.
- Tiers show again for Fireworks models: the recommended list names them by their short id
  (`kimi-k3`), which now matches Pi's long id (`accounts/fireworks/models/kimi-k3`). The list's
  Fireworks entries are the current models (Kimi K3, Kimi K3.1 Pro, GLM 5.3, Qwen 3.8 Max,
  DeepSeek V4.1 Flash), all experimental until measured.
- The Hub's recommended list is actually saved now: the session start asks for one `work_models`
  call while the saved list is missing or more than a day old, and the extension saves the answer
  (before, nothing fetched it, so tiers stayed `unknown`).

## [0.2.0]

- `/holycode-hub:models` manages your own model: lists the models you can use with the one in use
  and each one's tier, `add` offers shortcuts (Anthropic, OpenAI, Fireworks, OpenRouter, an EU /
  Swiss OpenAI-compatible endpoint, local Ollama) and every provider in Pi's catalogue and hands the
  key to Pi's own `/login`, `use` switches the model (with `--project`, stores only the model id),
  `test` sends one tiny request and names the problem in plain words, `remove` deletes a stored key.
- While no model is set, every Hub command stops with one line naming `/holycode-hub:models add`.
- The Hub's recommended model list (tiers and notes) is saved on each session, with a copy bundled
  in the package as the fallback.
- Your organisation's allowed model providers are applied: `use` refuses a model from another
  provider and `add` offers only the allowed ones.

## [0.1.0]

- First package: installs with `pi install`, adds the `holycode-hub` MCP server to Pi on first
  load, offers the Hub sign-in on the first session, and `/holycode-hub:login` signs in again.
