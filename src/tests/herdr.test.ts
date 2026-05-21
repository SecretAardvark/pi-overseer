import { describe, expect, test } from 'bun:test';
import { buildRolePrompt, spawnAgent } from '../herdr';
import { defaultConfig } from '../config';
import type { CommandRunner } from '../workspace';

describe('Herdr wrapper', () => {
  test('builds herdr agent start command with role prompt', async () => {
    const runner = new FakeRunner([{ stdout: '{"agentId":"agent-1","workspaceId":"ws-1","paneId":"pane-1"}', stderr: '' }]);

    const spawned = await spawnAgent(
      {
        role: 'implementer',
        taskId: 'td-123',
        workspacePath: '/repo/ws/td-123',
        prompt: 'Implement the feature',
        label: 'impl-td-123',
      },
      { config: defaultConfig, runner },
    );

    expect(runner.calls).toHaveLength(1);
    expect(runner.calls[0].command).toBe('herdr');
    expect(runner.calls[0].args.slice(0, 7)).toEqual([
      'agent',
      'start',
      'impl-td-123',
      '--cwd',
      '/repo/ws/td-123',
      '--split',
      'right',
    ]);
    expect(runner.calls[0].args).toContain('pi');
    expect(runner.calls[0].args).toContain('--append-system-prompt');
    expect(runner.calls[0].args.at(-1)).toBe('Implement the feature');
    expect(spawned).toEqual({ agentId: 'agent-1', workspaceId: 'ws-1', paneId: 'pane-1' });
  });

  test('role prompts include assigned role, task, workspace, denials, and handoff format', () => {
    const prompt = buildRolePrompt({ role: 'implementer', taskId: 'td-123', workspacePath: '/repo/ws/td-123' });

    expect(prompt).toContain('Role: implementer');
    expect(prompt).toContain('Task ID: td-123');
    expect(prompt).toContain('Allowed workspace path: /repo/ws/td-123');
    expect(prompt).toContain('Denied actions');
    expect(prompt).toContain('Required handoff format');
  });

  test('implementer, tester, and reviewer prompts differ', () => {
    const base = { taskId: 'td-123', workspacePath: '/repo/ws/td-123' };

    const implementer = buildRolePrompt({ ...base, role: 'implementer' });
    const tester = buildRolePrompt({ ...base, role: 'tester' });
    const reviewer = buildRolePrompt({ ...base, role: 'reviewer' });

    expect(implementer).toContain('edit code');
    expect(tester).toContain('record test results');
    expect(reviewer).toContain('inspect diffs');
    expect(new Set([implementer, tester, reviewer]).size).toBe(3);
  });

  test('parses non-json Herdr output best-effort', async () => {
    const runner = new FakeRunner([{ stdout: 'Started agent agent-7 in workspace ws-2 pane pane-9\n', stderr: '' }]);

    const spawned = await spawnAgent(
      { role: 'tester', workspacePath: '/repo/ws', prompt: 'Run tests', label: 'test-1' },
      { config: defaultConfig, runner },
    );

    expect(spawned).toEqual({ agentId: 'agent-7', workspaceId: 'ws-2', paneId: 'pane-9' });
  });
});

class FakeRunner implements CommandRunner {
  calls: Array<{ command: string; args: string[]; options?: { cwd?: string } }> = [];

  constructor(private responses: Array<{ stdout: string; stderr: string }>) {}

  async run(command: string, args: string[], options?: { cwd?: string }): Promise<{ stdout: string; stderr: string }> {
    this.calls.push({ command, args, options });
    return this.responses.shift() ?? { stdout: '', stderr: '' };
  }
}
