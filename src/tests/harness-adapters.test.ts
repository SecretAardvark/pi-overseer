import { expect, test } from 'bun:test';
import { defaultConfig } from '../config';
import { buildHarnessCommand } from '../harness-adapters';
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
