# Adaptive Overseer Worker Selection Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the overseer deterministically select and launch an appropriately sized pi, Codex, Claude Code, or Hermes worker while conditionally isolating mutating work in JJ workspaces.

**Architecture:** Add pure worker-selection and workspace-decision modules, typed harness adapters, and a dispatch service that composes them before calling the existing Herdr placement layer. Keep process construction argv-based, persist all selection/isolation metadata, and leave the pi tool layer responsible only for validation, authorization, and state updates.

**Tech Stack:** TypeScript, Bun test, TypeBox pi extension tools, Herdr CLI, Jujutsu CLI

---

## File Structure

- Create `src/worker-selection.ts`: pure role/complexity/profile resolution and override validation.
- Create `src/harness-adapters.ts`: typed command construction for pi, Codex, Claude Code, and Hermes.
- Create `src/workspace-policy.ts`: pure conditional isolation decision and collision-safe workspace naming.
- Create `src/dispatch.ts`: executable fallback, workspace preparation, prompt construction, and Herdr launch orchestration.
- Create `src/tests/worker-selection.test.ts`: policy matrix, overrides, and fallback ordering.
- Create `src/tests/harness-adapters.test.ts`: exact executable/argv and unsupported-combination tests.
- Create `src/tests/workspace-policy.test.ts`: isolation decision table and workspace naming.
- Create `src/tests/dispatch.test.ts`: fake-runner dispatch, fallback, and orphaned-workspace behavior.
- Modify `src/types.ts`: shared worker-selection and workspace-policy types.
- Modify `src/config.ts`: balanced built-in profiles, structured overlay merge, and validation.
- Modify `src/herdr.ts`: accept a prepared worker command and emit harness-neutral prompts.
- Modify `src/workspace.ts`: clean-status helper and collision-safe isolated workspace creation support.
- Modify `src/tools.ts`: extend spawn schema, normalize legacy calls, invoke dispatch, and persist metadata.
- Modify `src/state.ts`: optional selection, rejection, launch, and workspace metadata.
- Modify `src/status.ts`: compact harness/model/effort display.
- Modify existing tests under `src/tests/` where signatures and expected argv change.
- Modify `docs/overseer-dogfood.md`: document complexity, harness selection, overrides, and conditional isolation smoke checks.

### Task 1: Add Domain Types and Validated Default Configuration

**Files:**
- Modify: `src/types.ts`
- Modify: `src/config.ts`
- Test: `src/tests/policy.test.ts`

- [ ] **Step 1: Write failing configuration tests**

Add tests that assert the balanced defaults and a nested project override:

```ts
test('worker selection has balanced multi-harness defaults', () => {
  expect(defaultConfig.workerSelection.assignments.implementer.medium[0]).toBe('codex-luna-medium');
  expect(defaultConfig.workerSelection.assignments.researcher.low[0]).toBe('hermes-fast');
  expect(defaultConfig.workerSelection.assignments.reviewer.high[0]).toBe('claude-opus-high');
  expect(defaultConfig.workerSelection.executables).toEqual({
    pi: 'pi', codex: 'codex', claude: 'claude', hermes: 'hermes',
  });
});

test('project config replaces one assignment without erasing defaults', async () => {
  const dir = await makeTempDir();
  await writeProjectConfig(dir, {
    workerSelection: {
      assignments: { implementer: { medium: ['pi-luna-medium'] } },
      executables: { codex: 'codex-nightly' },
    },
  });

  const config = await loadConfig(dir);
  expect(config.workerSelection.assignments.implementer.medium).toEqual(['pi-luna-medium']);
  expect(config.workerSelection.assignments.reviewer.high).toEqual(['claude-opus-high', 'pi-sol-high']);
  expect(config.workerSelection.executables.codex).toBe('codex-nightly');
});

test('unknown profile references fail during config load', async () => {
  const dir = await makeTempDir();
  await writeProjectConfig(dir, {
    workerSelection: { assignments: { tester: { low: ['missing-profile'] } } },
  });
  await expect(loadConfig(dir)).rejects.toThrow('Unknown worker profile: missing-profile');
});
```

- [ ] **Step 2: Run the focused tests and verify failure**

Run: `bun test src/tests/policy.test.ts`

Expected: FAIL because `workerSelection` is absent from `OverseerConfig` and `defaultConfig`.

- [ ] **Step 3: Add shared domain types**

Append these definitions to `src/types.ts` and add `workerSelection: WorkerSelectionConfig` to `OverseerConfig`:

```ts
export type WorkerComplexity = 'low' | 'medium' | 'high';
export type WorkerHarness = 'pi' | 'codex' | 'claude' | 'hermes';
export type WorkerEffort = 'off' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';
export type WorkerWorkspaceMode = 'auto' | 'shared' | 'isolated';

export interface WorkerProfile {
  harness: WorkerHarness;
  model?: string;
  provider?: string;
  effort: WorkerEffort;
}

export interface WorkerSelectionConfig {
  executables: Record<WorkerHarness, string>;
  profiles: Record<string, WorkerProfile>;
  assignments: Record<Exclude<OverseerRole, 'overseer'>, Record<WorkerComplexity, string[]>>;
  workspace: { defaultMode: WorkerWorkspaceMode; baseRev: string };
}
```

Use this complete default profile set in `src/config.ts`:

```ts
workerSelection: {
  executables: { pi: 'pi', codex: 'codex', claude: 'claude', hermes: 'hermes' },
  profiles: {
    'pi-luna-medium': { harness: 'pi', model: 'openai-codex/gpt-5.6-luna', effort: 'medium' },
    'pi-sol-high': { harness: 'pi', model: 'openai-codex/gpt-5.6-sol', effort: 'high' },
    'codex-luna-medium': { harness: 'codex', model: 'gpt-5.6-luna', effort: 'medium' },
    'codex-sol-high': { harness: 'codex', model: 'gpt-5.6-sol', effort: 'high' },
    'claude-sonnet-medium': { harness: 'claude', model: 'sonnet', effort: 'medium' },
    'claude-sonnet-high': { harness: 'claude', model: 'sonnet', effort: 'high' },
    'claude-opus-high': { harness: 'claude', model: 'opus', effort: 'high' },
    'hermes-fast': { harness: 'hermes', effort: 'low' },
  },
  assignments: {
    implementer: {
      low: ['pi-luna-medium', 'codex-luna-medium'],
      medium: ['codex-luna-medium', 'pi-luna-medium'],
      high: ['codex-sol-high', 'pi-sol-high'],
    },
    researcher: {
      low: ['hermes-fast', 'claude-sonnet-medium'],
      medium: ['claude-sonnet-medium', 'pi-luna-medium'],
      high: ['pi-sol-high', 'claude-opus-high'],
    },
    tester: {
      low: ['hermes-fast', 'pi-luna-medium'],
      medium: ['codex-luna-medium', 'pi-luna-medium'],
      high: ['codex-sol-high', 'pi-sol-high'],
    },
    reviewer: {
      low: ['claude-sonnet-medium', 'pi-luna-medium'],
      medium: ['claude-sonnet-high', 'pi-sol-high'],
      high: ['claude-opus-high', 'pi-sol-high'],
    },
  },
  workspace: { defaultMode: 'auto', baseRev: '@' },
},
```

Merge `executables`, `profiles`, individual role/complexity assignments, and `workspace` by key. After merging, validate that every assignment contains at least one profile and every profile name exists.

- [ ] **Step 4: Run configuration tests**

Run: `bun test src/tests/policy.test.ts`

Expected: PASS.

- [ ] **Step 5: Record the logical change**

Run:

```bash
jj describe -m "feat: configure adaptive worker profiles"
jj new
```

### Task 2: Implement Pure Worker Selection

**Files:**
- Create: `src/worker-selection.ts`
- Create: `src/tests/worker-selection.test.ts`

- [ ] **Step 1: Write failing resolver tests**

Create tests with these cases:

```ts
import { describe, expect, test } from 'bun:test';
import { defaultConfig } from '../config';
import { resolveWorkerCandidates } from '../worker-selection';

describe('worker selection', () => {
  test('medium implementer prefers Codex Luna at medium effort', () => {
    const result = resolveWorkerCandidates(
      { role: 'implementer', complexity: 'medium' },
      defaultConfig.workerSelection,
    );
    expect(result[0]).toEqual(expect.objectContaining({
      profile: 'codex-luna-medium', harness: 'codex', model: 'gpt-5.6-luna', effort: 'medium', exact: false,
    }));
    expect(result[0].reason).toContain('implementer/medium');
  });

  test('named profile replaces role defaults', () => {
    const [candidate] = resolveWorkerCandidates(
      { role: 'researcher', complexity: 'high', profile: 'hermes-fast' },
      defaultConfig.workerSelection,
    );
    expect(candidate.profile).toBe('hermes-fast');
    expect(candidate.exact).toBe(true);
  });

  test('exact harness override requires a model except for Hermes', () => {
    expect(() => resolveWorkerCandidates(
      { role: 'implementer', complexity: 'medium', harness: 'codex' },
      defaultConfig.workerSelection,
    )).toThrow('model is required');
  });

  test('exact override produces one non-fallback candidate', () => {
    const result = resolveWorkerCandidates(
      { role: 'reviewer', complexity: 'high', harness: 'claude', model: 'opus', effort: 'xhigh' },
      defaultConfig.workerSelection,
    );
    expect(result).toEqual([expect.objectContaining({ harness: 'claude', model: 'opus', effort: 'xhigh', exact: true })]);
  });
});
```

- [ ] **Step 2: Run the new test and verify failure**

Run: `bun test src/tests/worker-selection.test.ts`

Expected: FAIL with module-not-found for `worker-selection`.

- [ ] **Step 3: Implement the resolver**

Create `src/worker-selection.ts` with exported request/result types and this flow:

```ts
import type {
  OverseerRole, WorkerComplexity, WorkerEffort, WorkerHarness,
  WorkerProfile, WorkerSelectionConfig,
} from './types';

export interface WorkerSelectionRequest {
  role: Exclude<OverseerRole, 'overseer'>;
  complexity: WorkerComplexity;
  profile?: string;
  harness?: WorkerHarness;
  model?: string;
  effort?: WorkerEffort;
}

export interface ResolvedWorkerCandidate extends WorkerProfile {
  profile: string;
  exact: boolean;
  reason: string;
}

export function resolveWorkerCandidates(
  request: WorkerSelectionRequest,
  config: WorkerSelectionConfig,
): ResolvedWorkerCandidate[] {
  if (request.harness) {
    if (request.harness !== 'hermes' && !request.model) {
      throw new Error(`model is required for exact ${request.harness} override`);
    }
    return [{
      profile: 'exact-override',
      harness: request.harness,
      model: request.model,
      effort: request.effort ?? 'medium',
      exact: true,
      reason: `exact override for ${request.role}/${request.complexity}`,
    }];
  }

  const names = request.profile
    ? [request.profile]
    : config.assignments[request.role][request.complexity];
  return names.map((profile) => {
    const value = config.profiles[profile];
    if (!value) throw new Error(`Unknown worker profile: ${profile}`);
    return {
      ...value,
      effort: request.effort ?? value.effort,
      profile,
      exact: Boolean(request.profile),
      reason: request.profile
        ? `explicit profile ${profile}`
        : `configured candidate for ${request.role}/${request.complexity}`,
    };
  });
}
```

Reject role `overseer` at the tool boundary; worker assignments intentionally cover only worker roles.

- [ ] **Step 4: Run resolver tests**

Run: `bun test src/tests/worker-selection.test.ts`

Expected: PASS.

- [ ] **Step 5: Record the logical change**

Run:

```bash
jj describe -m "feat: resolve worker profiles by role and complexity"
jj new
```

### Task 3: Add Typed Harness Adapters

**Files:**
- Create: `src/harness-adapters.ts`
- Create: `src/tests/harness-adapters.test.ts`

- [ ] **Step 1: Write exact argv tests**

Cover all harnesses and prove hostile prompt text stays in one argv element:

```ts
import type { WorkerEffort, WorkerHarness } from '../types';
import type { ResolvedWorkerCandidate } from '../worker-selection';

const context = {
  role: 'implementer' as const,
  taskId: 'td-123',
  cwd: '/repo/ws',
  prompt: 'edit code; rm -rf /',
  rolePrompt: 'ROLE INSTRUCTIONS',
  mayEdit: true,
};

function candidate(harness: WorkerHarness, model: string | undefined, effort: WorkerEffort): ResolvedWorkerCandidate {
  return { profile: `${harness}-test`, harness, model, effort, exact: false, reason: 'test' };
}

test('pi receives model, thinking, role env, and one prompt argument', () => {
  const command = buildHarnessCommand(
    { profile: 'pi-luna-medium', harness: 'pi', model: 'openai-codex/gpt-5.6-luna', effort: 'medium', exact: false, reason: 'test' },
    context,
    defaultConfig.workerSelection,
  );
  expect(command.executable).toBe('env');
  expect(command.args).toContain('PI_OVERSEER_ROLE=implementer');
  expect(command.args).toContain('--thinking');
  expect(command.args.at(-1)).toBe('edit code; rm -rf /');
});

test('codex uses workspace-write and reasoning config', () => {
  const command = buildHarnessCommand(candidate('codex', 'gpt-5.6-luna', 'medium'), context, defaultConfig.workerSelection);
  expect(command).toEqual(expect.objectContaining({ executable: 'codex' }));
  expect(command.args).toContain('workspace-write');
  expect(command.args).toContain('model_reasoning_effort="medium"');
});

test('claude reviewer uses plan permission mode', () => {
  const command = buildHarnessCommand(
    candidate('claude', 'sonnet', 'high'),
    { ...context, role: 'reviewer', mayEdit: false },
    defaultConfig.workerSelection,
  );
  expect(command.args).toEqual(expect.arrayContaining(['--model', 'sonnet', '--effort', 'high', '--permission-mode', 'plan']));
});

test('Hermes uses bounded query mode and embeds effort guidance', () => {
  const command = buildHarnessCommand(candidate('hermes', undefined, 'low'), context, defaultConfig.workerSelection);
  expect(command.args.slice(0, 2)).toEqual(['chat', '--query']);
  expect(command.args.at(command.args.indexOf('--query') + 1)).toContain('Requested effort: low');
});
```

- [ ] **Step 2: Run adapter tests and verify failure**

Run: `bun test src/tests/harness-adapters.test.ts`

Expected: FAIL with module-not-found for `harness-adapters`.

- [ ] **Step 3: Implement adapter construction**

Create these public interfaces and exhaustive harness switch:

```ts
export interface HarnessCommandContext {
  role: Exclude<OverseerRole, 'overseer'>;
  taskId?: string;
  cwd: string;
  prompt: string;
  rolePrompt: string;
  mayEdit: boolean;
}

export interface HarnessCommand {
  harness: WorkerHarness;
  executable: string;
  args: string[];
}

export function buildHarnessCommand(
  candidate: ResolvedWorkerCandidate,
  context: HarnessCommandContext,
  config: WorkerSelectionConfig,
): HarnessCommand {
  const executable = config.executables[candidate.harness];
  const combined = `${context.rolePrompt}\n\nRequested effort: ${candidate.effort}\n\nTask:\n${context.prompt}`;
  switch (candidate.harness) {
    case 'pi':
      return { harness: 'pi', executable: 'env', args: [
        `PI_OVERSEER_ROLE=${context.role}`, 'PI_OVERSEER_ENABLED=1', executable,
        ...(candidate.model ? ['--model', candidate.model] : []),
        '--thinking', candidate.effort, '--append-system-prompt', context.rolePrompt, context.prompt,
      ] };
    case 'codex':
      if (!candidate.model) throw new Error('Codex candidate requires model');
      return { harness: 'codex', executable, args: [
        '--model', candidate.model, '-c', `model_reasoning_effort="${candidate.effort}"`,
        '--sandbox', context.mayEdit ? 'workspace-write' : 'read-only', combined,
      ] };
    case 'claude':
      if (!candidate.model) throw new Error('Claude candidate requires model');
      if (candidate.effort === 'off' || candidate.effort === 'minimal') throw new Error(`Claude does not support effort ${candidate.effort}`);
      return { harness: 'claude', executable, args: [
        '--model', candidate.model, '--effort', candidate.effort,
        '--permission-mode', context.mayEdit ? 'acceptEdits' : 'plan', combined,
      ] };
    case 'hermes':
      return { harness: 'hermes', executable, args: [
        'chat', '--query', combined,
        ...(candidate.model ? ['--model', candidate.model] : []),
        ...(candidate.provider ? ['--provider', candidate.provider] : []),
        ...(context.mayEdit ? ['--checkpoints'] : []),
      ] };
  }
}
```

Keep each prompt/path/model as its own array element. Do not invoke a shell.

- [ ] **Step 4: Run adapter tests**

Run: `bun test src/tests/harness-adapters.test.ts`

Expected: PASS.

- [ ] **Step 5: Record the logical change**

Run:

```bash
jj describe -m "feat: add worker harness command adapters"
jj new
```

### Task 4: Generalize Herdr Launching and Worker Prompts

**Files:**
- Modify: `src/herdr.ts`
- Modify: `src/tests/herdr.test.ts`

- [ ] **Step 1: Replace pi-specific test expectations with prepared-command expectations**

Change spawn tests to pass a prepared command and add a non-pi prompt assertion:

```ts
test('starts a prepared worker command in the selected Herdr pane', async () => {
  const runner = new FakeRunner([
    { stdout: '{"result":{"type":"workspace_list","workspaces":[]}}', stderr: '' },
    { stdout: '{"result":{"workspace_id":"herdr-task-1"}}', stderr: '' },
    { stdout: '{"agentId":"agent-1","workspaceId":"herdr-task-1","paneId":"pane-1"}', stderr: '' },
  ]);
  await spawnAgent({
    taskId: 'td-123', jjWorkspacePath: '/repo/ws', herdrWorkspaceLabel: 'td-123', label: 'impl',
    command: { executable: 'codex', args: ['--model', 'gpt-5.6-luna', 'work'] },
  }, { config: defaultConfig, runner, env: {} });
  expect(runner.calls[2].args.slice(-5)).toEqual(['--', 'codex', '--model', 'gpt-5.6-luna', 'work']);
});

test('generic role prompt does not mention overseer tools', () => {
  const prompt = buildRolePrompt({ role: 'researcher', taskId: 'td-123', jjWorkspacePath: '/repo', mayEdit: false });
  expect(prompt).toContain('Use the Herdr and JJ skills available in your harness');
  expect(prompt).toContain('Edits allowed: no');
  expect(prompt).not.toContain('overseer_');
});
```

Update existing `spawnAgent` calls in this test file to provide `command: { executable: 'pi', args: ['work'] }` rather than role/prompt fields.

- [ ] **Step 2: Run Herdr tests and verify failure**

Run: `bun test src/tests/herdr.test.ts`

Expected: FAIL because `SpawnAgentArgs` still constructs pi internally.

- [ ] **Step 3: Refactor Herdr to execute prepared commands**

Use this shape:

```ts
export interface SpawnAgentArgs {
  taskId?: string;
  workspacePath?: string;
  jjWorkspacePath?: string;
  herdrWorkspaceLabel?: string;
  herdrWorkspaceId?: string;
  placement?: 'current-workspace' | 'new-workspace';
  label: string;
  command: { executable: string; args: string[] };
}
```

Replace the hard-coded tail of `herdr agent start` with:

```ts
'--',
args.command.executable,
...args.command.args,
```

Extend `buildRolePrompt` with `mayEdit: boolean` and add these exact neutral lines:

```ts
`Edits allowed: ${args.mayEdit ? 'yes' : 'no'}`,
'- Use the Herdr and JJ skills available in your harness.',
'- Do not assume pi-overseer extension tools are available.',
```

Retain role responsibilities, external-effect restrictions, assigned path, and structured handoff fields.

- [ ] **Step 4: Run Herdr tests**

Run: `bun test src/tests/herdr.test.ts`

Expected: PASS.

- [ ] **Step 5: Record the logical change**

Run:

```bash
jj describe -m "refactor: launch prepared commands through Herdr"
jj new
```

### Task 5: Implement Conditional JJ Workspace Decisions

**Files:**
- Create: `src/workspace-policy.ts`
- Create: `src/tests/workspace-policy.test.ts`
- Modify: `src/workspace.ts`
- Modify: `src/tests/workspace.test.ts`

- [ ] **Step 1: Write the workspace decision table**

```ts
import { describe, expect, test } from 'bun:test';
import { decideWorkspace, nextWorkspaceName } from '../workspace-policy';

const base = { role: 'implementer' as const, mode: 'auto' as const, mayEdit: true, dirty: false, activeMutatingOwner: false, independent: false };

test('clean sequential implementer shares', () => {
  expect(decideWorkspace(base)).toEqual({ isolated: false, reason: 'clean sequential implementer' });
});

test('parallel implementer isolates', () => {
  expect(decideWorkspace({ ...base, activeMutatingOwner: true })).toEqual({ isolated: true, reason: 'target owned by active mutating worker' });
});

test('dirty target isolates implementer', () => {
  expect(decideWorkspace({ ...base, dirty: true }).isolated).toBe(true);
});

test('reviewer shares read-only even when target is dirty', () => {
  expect(decideWorkspace({ ...base, role: 'reviewer', mayEdit: false, dirty: true }).isolated).toBe(false);
});

test('editing tester always isolates', () => {
  expect(decideWorkspace({ ...base, role: 'tester', mayEdit: true }).isolated).toBe(true);
});

test('explicit modes win', () => {
  expect(decideWorkspace({ ...base, mode: 'isolated' }).isolated).toBe(true);
  expect(decideWorkspace({ ...base, mode: 'shared', dirty: true }).isolated).toBe(false);
});

test('workspace names avoid collisions', () => {
  expect(nextWorkspaceName('td-123', 'implementer', ['td-123-implementer', 'td-123-implementer-2'])).toBe('td-123-implementer-3');
});
```

- [ ] **Step 2: Run policy tests and verify failure**

Run: `bun test src/tests/workspace-policy.test.ts`

Expected: FAIL with module-not-found for `workspace-policy`.

- [ ] **Step 3: Implement the pure policy**

Create `src/workspace-policy.ts`:

```ts
export interface WorkspaceDecisionInput {
  role: Exclude<OverseerRole, 'overseer'>;
  mode: WorkerWorkspaceMode;
  mayEdit: boolean;
  dirty: boolean;
  activeMutatingOwner: boolean;
  independent: boolean;
}

export function decideWorkspace(input: WorkspaceDecisionInput): { isolated: boolean; reason: string } {
  if (input.mode === 'isolated') return { isolated: true, reason: 'explicit isolated mode' };
  if (input.mode === 'shared') return { isolated: false, reason: 'explicit shared mode' };
  if (input.independent) return { isolated: true, reason: 'independent retry or review requested' };
  if (input.role === 'reviewer' || input.role === 'researcher' || !input.mayEdit) {
    return { isolated: false, reason: 'read-only worker' };
  }
  if (input.role === 'tester') return { isolated: true, reason: 'editing tester' };
  if (input.activeMutatingOwner) return { isolated: true, reason: 'target owned by active mutating worker' };
  if (input.dirty) return { isolated: true, reason: 'target has pre-existing changes' };
  return { isolated: false, reason: 'clean sequential implementer' };
}

export function nextWorkspaceName(taskId: string, role: OverseerRole, existing: string[]): string {
  const base = `${taskId}-${role}`.replace(/[^a-zA-Z0-9._-]/g, '-');
  if (!existing.includes(base)) return base;
  let suffix = 2;
  while (existing.includes(`${base}-${suffix}`)) suffix += 1;
  return `${base}-${suffix}`;
}
```

- [ ] **Step 4: Add and test a clean-status helper**

Add this test to `src/tests/workspace.test.ts`:

```ts
test('recognizes clean and dirty JJ status output', () => {
  expect(isWorkspaceDirty('The working copy has no changes.\n')).toBe(false);
  expect(isWorkspaceDirty('Working copy changes:\nM src/a.ts\n')).toBe(true);
});
```

Export this implementation from `src/workspace.ts`:

```ts
export function isWorkspaceDirty(status: string): boolean {
  return !status.includes('The working copy has no changes.');
}
```

Run: `bun test src/tests/workspace-policy.test.ts src/tests/workspace.test.ts`

Expected: PASS.

- [ ] **Step 5: Record the logical change**

Run:

```bash
jj describe -m "feat: decide conditional JJ workspace isolation"
jj new
```

### Task 6: Compose Selection, Workspace Preparation, and Fallback

**Files:**
- Create: `src/dispatch.ts`
- Create: `src/tests/dispatch.test.ts`

- [ ] **Step 1: Write fake-runner dispatch tests**

Define a recording fake runner and cover these observable flows:

```ts
test('medium implementer falls back from missing Codex to pi Luna', async () => {
  const runner = new ScriptedRunner([
    response('jj status', 'The working copy has no changes.\n'),
    failure('which codex', 'not found'),
    response('which pi', '/usr/bin/pi\n'),
    response('herdr workspace list', '{"result":{"workspaces":[]}}'),
    response('herdr workspace create', '{"result":{"workspace_id":"w-1"}}'),
    response('herdr agent start', '{"agentId":"a-1","paneId":"p-1","workspaceId":"w-1"}'),
  ]);
  const result = await dispatchWorker(request({ complexity: 'medium' }), context(runner));
  expect(result.selection.harness).toBe('pi');
  expect(result.rejections).toEqual([expect.objectContaining({ profile: 'codex-luna-medium', reason: expect.stringContaining('not available') })]);
  expect(result.workspace.isolated).toBe(false);
});

test('dirty implementer creates an isolated workspace from @', async () => {
  const runner = runnerForDirtyIsolatedSpawn();
  const result = await dispatchWorker(request({ complexity: 'low' }), context(runner));
  expect(result.workspace).toEqual(expect.objectContaining({ isolated: true, reason: 'target has pre-existing changes' }));
  expect(runner.calls.some(call => call.command === 'jj' && call.args.slice(0, 2).join(' ') === 'workspace add')).toBe(true);
});

test('total launch failure returns retained workspace metadata', async () => {
  const runner = runnerForCreatedWorkspaceAndFailedCandidates();
  await expect(dispatchWorker(request({ workspaceMode: 'isolated' }), context(runner))).rejects.toMatchObject({
    workspace: expect.objectContaining({ isolated: true, path: expect.any(String) }),
    rejections: expect.any(Array),
  });
  expect(runner.calls.some(call => call.args.includes('forget'))).toBe(false);
});
```

Implement `ScriptedRunner` by matching `command` plus `args.join(' ')` so added probes cannot silently consume the wrong response.

- [ ] **Step 2: Run dispatch tests and verify failure**

Run: `bun test src/tests/dispatch.test.ts`

Expected: FAIL with module-not-found for `dispatch`.

- [ ] **Step 3: Implement dispatch request/result types and orchestration**

Create `src/dispatch.ts` around these interfaces:

```ts
export interface DispatchWorkerRequest extends WorkerSelectionRequest {
  taskId?: string;
  targetPath: string;
  workspaceMode: WorkerWorkspaceMode;
  mayEdit: boolean;
  independent: boolean;
  baseRev: string;
  herdrWorkspaceLabel?: string;
  herdrWorkspaceId?: string;
  label: string;
  prompt: string;
}

export interface CandidateRejection { profile: string; harness: WorkerHarness; reason: string }
export interface DispatchWorkspace {
  path: string;
  isolated: boolean;
  reason: string;
  changeId?: string;
  baseRev?: string;
}
export interface DispatchWorkerResult {
  spawned: SpawnedHerdrAgent;
  selection: ResolvedWorkerCandidate;
  selectionReason: string;
  rejections: CandidateRejection[];
  workspace: DispatchWorkspace;
}

export interface DispatchContext {
  projectRoot: string;
  config: OverseerConfig;
  runner: CommandRunner;
  env?: Pick<NodeJS.ProcessEnv, 'HERDR_ENV'>;
  agents: OverseerAgentRecord[];
}
```

Implement this sequence in `dispatchWorker`:

1. Load current agents supplied in the dispatch context and detect an active (`starting`, `running`, or `blocked`) mutating owner of `targetPath`.
2. Run `jj status` in `targetPath`, parse with `isWorkspaceDirty`, and call `decideWorkspace`.
3. When isolated, call `listWorkspaces`, choose `nextWorkspaceName`, then call `createWorkspace` using `baseRev`.
4. Build the neutral role prompt with the final path.
5. Resolve candidates in order.
6. Probe each candidate with `which <configured executable>`; for pi probe the configured pi executable rather than the adapter wrapper `env`.
7. Build the adapter command and call `spawnAgent`.
8. Record each unavailable executable, adapter validation failure, or Herdr launch failure.
9. Stop on first successful pane creation.
10. Throw a `DispatchError` carrying `workspace` and `rejections` if every candidate fails.

Use a typed error:

```ts
export class DispatchError extends Error {
  constructor(message: string, public workspace: DispatchWorkspace, public rejections: CandidateRejection[]) {
    super(message);
    this.name = 'DispatchError';
  }
}
```

Exact overrides have one candidate and therefore never silently downgrade. Do not clean up a JJ workspace in the error path.

- [ ] **Step 4: Run dispatch tests**

Run: `bun test src/tests/dispatch.test.ts`

Expected: PASS.

- [ ] **Step 5: Record the logical change**

Run:

```bash
jj describe -m "feat: dispatch workers with fallback and JJ isolation"
jj new
```

### Task 7: Expose Adaptive Dispatch Through the Overseer Tool and State

**Files:**
- Modify: `src/tools.ts`
- Modify: `src/state.ts`
- Modify: `src/status.ts`
- Modify: `src/tests/tools.test.ts`
- Modify: `src/tests/state.test.ts`
- Modify: `src/tests/status.test.ts`

- [ ] **Step 1: Write failing tool/state/status tests**

Update every successful `overseer_spawn_agent` call in `src/tests/tools.test.ts` to include `complexity: 'medium'`. Add:

```ts
test('spawn records adaptive selection and workspace metadata', async () => {
  const projectRoot = await makeTempDir();
  const pi = new FakePi();
  const runner = runnerForPiFallbackSpawn();
  registerOverseerTools(pi as never, { runner, getRole: () => 'overseer', env: {} });

  const result = await pi.execute('overseer_spawn_agent', {
    role: 'implementer', complexity: 'medium', taskId: 'td-123',
    jjWorkspacePath: projectRoot, prompt: 'work', label: 'impl-1',
  }, { cwd: projectRoot });

  expect(result.details).toEqual(expect.objectContaining({
    harness: 'pi', model: 'openai-codex/gpt-5.6-luna', effort: 'medium', workspaceMode: 'shared',
  }));
  expect(await loadAgents(projectRoot)).toEqual([expect.objectContaining({
    complexity: 'medium', harness: 'pi', model: 'openai-codex/gpt-5.6-luna', effort: 'medium',
    workspaceMode: 'shared', selectionReason: expect.any(String),
  })]);
});

test('legacy stored tool args default to medium complexity', () => {
  const pi = new FakePi();
  registerOverseerTools(pi as never, { runner: new FakeRunner(), getRole: () => 'overseer' });
  const tool = pi.tools.find(candidate => candidate.name === 'overseer_spawn_agent');
  expect(tool.prepareArguments({ role: 'reviewer', prompt: 'review', label: 'r', jjWorkspacePath: '/repo' }).complexity).toBe('medium');
});
```

Extend `FakePi.execute` to apply `prepareArguments` before calling `execute`, matching pi runtime behavior.

Add optional metadata to the state round-trip fixture and assert the status widget includes `pi/luna:medium`.

- [ ] **Step 2: Run focused tests and verify failure**

Run: `bun test src/tests/tools.test.ts src/tests/state.test.ts src/tests/status.test.ts`

Expected: FAIL because schemas, records, and widget output lack adaptive fields.

- [ ] **Step 3: Extend state records**

Add these optional fields to `OverseerAgentRecord`:

```ts
complexity?: WorkerComplexity;
profile?: string;
harness?: WorkerHarness;
provider?: string;
model?: string;
effort?: WorkerEffort;
selectionReason?: string;
candidateRejections?: Array<{ profile: string; harness: WorkerHarness; reason: string }>;
workspaceMode?: 'shared' | 'isolated';
workspaceReason?: string;
launchError?: string;
```

No state migration function is needed because all fields are optional.

- [ ] **Step 4: Extend and normalize the tool schema**

Add required `complexity` and optional override/isolation fields to `overseer_spawn_agent`. Add:

```ts
prepareArguments(args) {
  if (!args || typeof args !== 'object') return args;
  const input = args as Record<string, unknown>;
  return input.complexity === undefined ? { ...input, complexity: 'medium' } : input;
},
```

Reject `role: 'overseer'` for worker dispatch. Derive `mayEdit` as `true` for implementers and `false` for other roles unless supplied. Derive target path from `jjWorkspacePath`, deprecated `workspacePath`, or `ctx.cwd`. Call `dispatchWorker` with loaded agents and the merged config.

On success, persist:

```ts
complexity: params.complexity,
profile: result.selection.profile,
harness: result.selection.harness,
provider: result.selection.provider,
model: result.selection.model,
effort: result.selection.effort,
selectionReason: result.selectionReason,
candidateRejections: result.rejections,
workspaceMode: result.workspace.isolated ? 'isolated' : 'shared',
workspaceReason: result.workspace.reason,
```

Return the same fields in tool `details`. On `DispatchError`, persist a failed starting record when `taskId` is available, including retained workspace path, rejection history, and `launchError`, then rethrow so pi marks the tool result as failed.

- [ ] **Step 5: Add compact status rendering**

Change the widget heading to include `Worker` and render a short descriptor:

```ts
const worker = agent.harness
  ? `${agent.harness}/${shortModel(agent.model)}:${agent.effort ?? '-'}`
  : '-';
lines.push(`${pad(agent.agentId, 11)} ${pad(agent.role, 12)} ${pad(agent.taskId ?? '-', 10)} ${pad(worker, 24)} ${pad(agent.workspacePath, 15)} ${agent.status}`);
```

Implement `shortModel` by returning the final slash-delimited model component and removing `gpt-5.6-`; leave unknown models unchanged.

- [ ] **Step 6: Run focused tests**

Run: `bun test src/tests/tools.test.ts src/tests/state.test.ts src/tests/status.test.ts`

Expected: PASS.

- [ ] **Step 7: Record the logical change**

Run:

```bash
jj describe -m "feat: expose adaptive worker dispatch in overseer tools"
jj new
```

### Task 8: Update End-to-End Coverage and Operator Documentation

**Files:**
- Modify: `src/tests/e2e-overseer.test.ts`
- Modify: `docs/overseer-dogfood.md`

- [ ] **Step 1: Replace direct legacy spawning in the end-to-end test**

Use `dispatchWorker` with a fake runner sequence that includes JJ status, executable probe, Herdr placement, and pane creation. Assert:

```ts
expect(dispatched.selection).toEqual(expect.objectContaining({
  harness: 'codex', model: 'gpt-5.6-luna', effort: 'medium',
}));
expect(dispatched.workspace.isolated).toBe(false);
```

Keep the existing handoff and integration-gate assertions unchanged, using `dispatched.spawned.agentId` and `dispatched.workspace.path`.

- [ ] **Step 2: Run the end-to-end test and fix only signature/fixture drift**

Run: `bun test src/tests/e2e-overseer.test.ts`

Expected: PASS with no real harness process launched.

- [ ] **Step 3: Update the dogfood checklist**

Add this spawn example:

```text
Call overseer_spawn_agent with:
  role: implementer
  complexity: medium
  workspaceMode: auto
  taskId: td-123
```

Document these checks:

- the result explains selected harness/model/effort
- a missing preferred executable records a fallback reason
- clean sequential implementation shares the current JJ workspace
- parallel or dirty-target implementation creates a separate JJ workspace
- editing testers get isolated workspaces
- researchers and reviewers inspect read-only
- `harness`, `model`, `effort`, or `profile` can explicitly override defaults
- non-pi workers rely on harness permissions and neutral prompts, not overseer tools

- [ ] **Step 4: Run the complete suite**

Run: `bun test`

Expected: all tests pass with zero failures.

- [ ] **Step 5: Inspect the final diff and type-facing test coverage**

Run:

```bash
jj diff --stat
jj diff
```

Expected: only the files listed in this plan are changed; no generated files, credentials, or `.pi/overseer` runtime state is present.

- [ ] **Step 6: Record the final documentation/test change**

Run:

```bash
jj describe -m "test: cover adaptive multi-harness worker dispatch"
```

Do not create another empty change after the final task.

## Final Verification

- [ ] Run `bun test src/tests/worker-selection.test.ts src/tests/harness-adapters.test.ts src/tests/workspace-policy.test.ts src/tests/dispatch.test.ts` and confirm all focused feature tests pass.
- [ ] Run `bun test` and confirm the full suite passes.
- [ ] Run `jj status` and confirm the working copy contains only intended implementation-plan changes.
- [ ] Run `jj log -r '::@ & mutable()' --no-graph` and report the resulting change stack for review.
- [ ] Report workspace name, current change ID, touched files, tests run, fallback behavior verified, and any model aliases that require local dogfood validation.
