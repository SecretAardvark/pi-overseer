# Adaptive Overseer Worker Selection Design

## Summary

The overseer will select worker harnesses, models, and reasoning effort deterministically from the requested role and an overseer-supplied complexity level. It will support pi, Codex, Claude Code, and Hermes, use balanced defaults with ordered fallbacks, and retain explicit overrides. Worker processes will run in separate Herdr panes. JJ workspace isolation will be conditional rather than universal.

## Goals

- Let a high-capability overseer delegate routine work to an appropriately cheaper worker, such as GPT Sol/high spawning GPT Luna/medium.
- Select among installed pi, Codex, Claude Code, and Hermes harnesses according to role and complexity.
- Keep selection deterministic, explainable, configurable, and testable without an additional model call.
- Avoid assuming that Codex, Claude Code, or Hermes workers have the pi-overseer extension.
- Create separate JJ workspaces when isolation is useful, while avoiding unnecessary workspace overhead for safe sequential work.
- Preserve compatibility with existing state and resumed tool calls.

## Non-goals

- Inferring task complexity from prompt prose.
- Benchmarking models dynamically or optimizing from historical task outcomes.
- Supporting arbitrary shell command templates in configuration.
- Installing, authenticating, or configuring external harnesses.
- Giving non-pi harnesses access to pi-overseer tools.
- Automatically integrating or deleting a worker's JJ workspace.

## Selection API

`overseer_spawn_agent` will accept the existing role, task, prompt, label, and workspace fields plus:

- `complexity: "low" | "medium" | "high"`
- `workspaceMode?: "auto" | "shared" | "isolated"` (default `auto`)
- `mayEdit?: boolean` (derived from role when omitted)
- `baseRev?: string` (default `@` when isolation is selected)
- `independent?: boolean` (requests retry/review isolation under `auto`)
- `profile?: string`
- `harness?: "pi" | "codex" | "claude" | "hermes"`
- `model?: string`
- `effort?: "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max"`

The overseer must choose complexity. The extension will not infer it. For compatibility, `prepareArguments` will normalize tool calls stored by older sessions to `complexity: "medium"`; new tool calls expose complexity as required.

Overrides are applied in this order: exact harness/model/effort overrides, named profile override, then the role/complexity default. Invalid or unsupported exact overrides fail clearly instead of silently choosing a different model. Default/profile candidates may fall back in configured order.

## Policy Resolver

A pure resolver maps `(role, complexity)` to an ordered list of typed candidates. Each candidate contains:

- profile name
- harness
- optional provider
- model
- effort
- mutation capability
- harness permission/sandbox mode
- selection rationale

Balanced built-in defaults are:

| Role | Low | Medium | High |
|---|---|---|---|
| Implementer | pi, GPT Luna, medium | Codex, GPT Luna, medium | Codex, GPT Sol, high |
| Researcher | Hermes configured fast/default model | Claude Sonnet, medium | pi, GPT Sol, high |
| Tester | Hermes configured fast/default model | Codex, GPT Luna, medium | Codex, GPT Sol, high |
| Reviewer | Claude Sonnet, medium | Claude Sonnet, high | Claude Opus, high |

Each cell has configured fallback candidates rather than a single hard dependency. Defaults use model aliases accepted by the relevant harness. Project configuration can replace candidate ordering and exact aliases when local subscriptions expose different names.

The resolver returns both the selected candidate and a human-readable reason. It has no filesystem or process side effects.

## Harness Adapters

A typed adapter converts a resolved candidate and spawn context into an executable plus an argv array. No adapter produces a shell command string.

- **pi:** passes `--model`, `--thinking`, and `--append-system-prompt`; pi workers also receive `PI_OVERSEER_ROLE` and `PI_OVERSEER_ENABLED`.
- **Codex:** passes `--model`, a validated reasoning-effort config override, and `read-only` or `workspace-write` sandbox policy.
- **Claude Code:** passes `--model`, `--effort`, and a role-appropriate permission mode.
- **Hermes:** passes `--model` and optional `--provider`. Because its CLI has no common effort flag, the adapter includes the requested effort in the worker instructions.

The adapter registry validates whether a candidate's effort and permission settings are meaningful for that harness. Unsupported combinations are rejected or clamped only where configuration explicitly permits clamping.

The spawn flow checks executable availability before invoking `herdr agent start`. It skips unavailable default candidates and records the reason. A Herdr launch failure can advance to the next default candidate. Once Herdr reports a successfully created pane, the extension does not launch a duplicate fallback merely because the interactive process later exits; that failure is recorded for overseer recovery.

## Worker Prompt Contract

All workers receive a harness-neutral prompt containing:

- role and task ID
- task-group label
- assigned JJ workspace path
- whether edits are allowed
- role responsibility
- denied external or integration actions
- expected checks and evidence
- structured handoff fields
- instructions to use available Herdr and JJ skills

The prompt never tells non-pi workers to call overseer extension tools. Pi-specific environment variables and extension policy are added only by the pi adapter.

For Codex, Claude Code, and Hermes, enforcement is layered: harness sandbox/permission settings provide the hard boundary where supported, while role restrictions and handoff requirements are prompt instructions. The extension does not claim that pi-overseer command interception applies inside those harnesses.

## Conditional JJ Workspace Policy

Herdr panes and JJ workspaces remain separate concepts. Every worker gets a separate Herdr pane, but workers may safely share a JJ working copy when sequential.

`workspaceMode: "auto"` applies these rules in order:

1. Honor an explicitly supplied `jjWorkspacePath` as the target.
2. If `independent` is true, create an isolated workspace.
3. Researchers and reviewers use the target workspace read-only.
4. Testers are read-only unless `mayEdit` is true; an editing tester receives an isolated workspace.
5. If an implementer is starting while another active mutating worker owns the target path, create an isolated workspace.
6. If the target has pre-existing JJ working-copy changes, create an isolated workspace for the implementer.
7. Otherwise, a single sequential implementer may use the current target workspace.

`workspaceMode: "shared"` bypasses automatic isolation after validating that the requested role and path are compatible. `workspaceMode: "isolated"` always creates a workspace.

An isolated workspace starts from `baseRev`, defaulting to the current revision `@`, and uses a collision-safe name derived from task, role, and a suffix. The existing workspace creation component remains the single implementation path.

If workspace creation succeeds and every harness candidate fails to launch, the extension records the workspace and failure. It does not automatically forget the workspace or remove files. Cleanup and integration remain overseer decisions.

## Configuration

`.pi/overseer/config.json` gains a structured worker-selection section containing:

- harness executable names
- named profiles
- role/complexity candidate lists
- model aliases and effort levels
- harness sandbox/permission defaults
- workspace policy defaults

Configuration is merged over built-in defaults and validated eagerly when loaded. Candidate commands are represented as typed fields; arbitrary argv or shell templates are not accepted. Existing version-1 configuration remains valid when the new section is absent.

## State and Observability

Agent records gain optional fields so old state continues to load:

- requested complexity
- selected profile
- harness, provider, model, and effort
- selection reason
- rejected candidates and fallback reasons
- workspace mode and isolation reason
- launch error, when present

Tool output and the overseer dashboard show the selected harness/model/effort and workspace mode. Detailed rejection history remains in structured result/state rather than making the compact widget excessively wide.

## Error Handling

- Invalid complexity, profile, harness, model, or effort overrides fail before workspace or pane creation.
- Missing default-candidate executables produce fallback records, not immediate failure.
- Candidate adapter validation failures advance only when the candidate came from a fallback policy; exact user overrides fail.
- Herdr launch failures are aggregated if all candidates fail.
- A created JJ workspace is retained and marked orphaned after total launch failure.
- State writes occur after each durable resource is created so interrupted runs remain recoverable.
- Prompts, paths, labels, and model names are passed as argv elements and never interpolated into a shell command.

## Testing

Unit tests will cover:

- all role/complexity default resolutions
- profile and exact overrides
- invalid combinations and effort handling
- deterministic fallback ordering and explanations
- argv construction for all four adapters
- pi-specific versus harness-neutral prompts
- conditional workspace decision-table cases
- configuration merge and validation
- state compatibility with records lacking new fields
- legacy spawn argument normalization

Fake-runner integration tests will cover:

- successful spawn through each harness
- unavailable executable fallback
- Herdr launch failure fallback and aggregate errors
- shared sequential implementation
- isolated parallel or dirty-workspace implementation
- retained orphan workspace after total launch failure
- recorded selection and workspace metadata

No test will launch or authenticate a real model harness.

## Acceptance Criteria

- An overseer can request an implementer with `complexity: "medium"` and receive a GPT Luna/medium worker in a separate Herdr pane by default.
- Role/complexity policy can choose pi, Codex, Claude Code, or Hermes and explain the choice.
- Missing preferred harnesses fall back deterministically.
- Non-pi workers receive complete role and handoff instructions without references to unavailable overseer tools.
- A clean sequential implementation can share the current JJ workspace.
- Parallel, dirty-target, editing-tester, or explicitly independent work receives an isolated JJ workspace under the documented rules.
- Existing configuration, state, and resumed spawn calls remain usable.
