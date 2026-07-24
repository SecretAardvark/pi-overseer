import { describe, expect, test } from 'bun:test';
import { buildRolePrompt, spawnAgent } from '../herdr';
import { defaultConfig } from '../config';
import type { CommandRunner } from '../workspace';

describe('Herdr wrapper', () => {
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

  test('focuses shared Herdr task workspace before starting role pane', async () => {
    const runner = new FakeRunner([
      { stdout: '{"result":{"type":"workspace_list","workspaces":[]}}', stderr: '' },
      { stdout: '{"result":{"workspace_id":"herdr-task-1"}}', stderr: '' },
      { stdout: '{"agentId":"agent-1","workspaceId":"herdr-task-1","paneId":"pane-1"}', stderr: '' },
    ]);

    const spawned = await spawnAgent(
      {
        role: 'implementer',
        taskId: 'td-123',
        jjWorkspacePath: '/repo/ws/td-123',
        herdrWorkspaceLabel: 'url health demo',
        command: { executable: 'pi', args: ['Implement the feature'] },
        label: 'impl-td-123',
      },
      { config: defaultConfig, runner, env: {} },
    );

    expect(runner.calls).toHaveLength(3);
    expect(runner.calls[0]).toEqual({ command: 'herdr', args: ['workspace', 'list'], options: undefined });
    expect(runner.calls[1]).toEqual({ command: 'herdr', args: ['workspace', 'create', '--cwd', '/repo/ws/td-123', '--label', 'url health demo', '--focus'], options: undefined });
    expect(runner.calls[2].args.slice(0, 9)).toEqual([
      'agent',
      'start',
      'impl-td-123',
      '--workspace',
      'herdr-task-1',
      '--cwd',
      '/repo/ws/td-123',
      '--split',
      'right',
    ]);
    expect(runner.calls[2].args.slice(-3)).toEqual(['--', 'pi', 'Implement the feature']);
    expect(spawned).toEqual({ agentId: 'agent-1', workspaceId: 'herdr-task-1', paneId: 'pane-1' });
  });

  test('inside Herdr defaults to the current focused workspace instead of creating a task workspace', async () => {
    const runner = new FakeRunner([
      { stdout: '{"result":{"panes":[{"pane_id":"coordinator","focused":true,"workspace_id":"w-current"}]}}', stderr: '' },
      { stdout: '{"id":"cli:agent:start","result":{"agent":{"name":"mock overseer spawn test","pane_id":"pane-review","workspace_id":"w-current","agent_status":"working","cwd":"/home/ch4d/dev/js/FlowForge"}}}', stderr: '' },
    ]);

    const spawned = await spawnAgent(
      { role: 'reviewer', taskId: 'mock-overseer-spawn-test', jjWorkspacePath: '/home/ch4d/dev/js/FlowForge', command: { executable: 'pi', args: ['review'] }, label: 'mock overseer spawn test' },
      { config: defaultConfig, runner, env: { HERDR_ENV: '1' } },
    );

    expect(runner.calls[0].args).toEqual(['pane', 'list']);
    expect(runner.calls.map((call) => call.args.join(' '))).not.toContain('workspace create');
    expect(runner.calls[1].args[runner.calls[1].args.indexOf('--workspace') + 1]).toBe('w-current');
    expect(runner.calls[1].args[runner.calls[1].args.indexOf('--cwd') + 1]).toBe('/home/ch4d/dev/js/FlowForge');
    expect(spawned).toEqual({ agentId: 'pane-review', workspaceId: 'w-current', paneId: 'pane-review', status: 'working' });
  });

  test('explicit new-workspace placement creates a Herdr workspace', async () => {
    const runner = new FakeRunner([
      { stdout: '{"result":{"type":"workspace_list","workspaces":[]}}', stderr: '' },
      { stdout: '{"result":{"workspace":{"workspace_id":"w-new"}}}', stderr: '' },
      { stdout: '{"agentId":"agent-1","workspaceId":"w-new","paneId":"pane-1"}', stderr: '' },
    ]);

    await spawnAgent(
      { role: 'reviewer', taskId: 'td-123', jjWorkspacePath: '/repo/ws', placement: 'new-workspace', herdrWorkspaceLabel: 'td-123', command: { executable: 'pi', args: ['review'] }, label: 'reviewer' },
      { config: defaultConfig, runner, env: { HERDR_ENV: '1' } },
    );

    expect(runner.calls[0].args).toEqual(['workspace', 'list']);
    expect(runner.calls[1].args).toEqual(['workspace', 'create', '--cwd', '/repo/ws', '--label', 'td-123', '--focus']);
  });

  test('explicit Herdr workspace id wins over current workspace and placement', async () => {
    const runner = new FakeRunner([{ stdout: '{"agentId":"agent-1","workspaceId":"w-explicit","paneId":"pane-1"}', stderr: '' }]);

    await spawnAgent(
      { role: 'reviewer', taskId: 'td-123', jjWorkspacePath: '/repo/ws', herdrWorkspaceId: 'w-explicit', placement: 'new-workspace', command: { executable: 'pi', args: ['review'] }, label: 'reviewer' },
      { config: defaultConfig, runner, env: { HERDR_ENV: '1' } },
    );

    expect(runner.calls).toHaveLength(1);
    expect(runner.calls[0].args[runner.calls[0].args.indexOf('--workspace') + 1]).toBe('w-explicit');
  });

  test('uses nested Herdr create response workspace id, not the top-level cli command id', async () => {
    const runner = new FakeRunner([
      { stdout: '{"id":"cli:workspace:list","result":{"type":"workspace_list","workspaces":[]}}', stderr: '' },
      { stdout: '{"id":"cli:workspace:create","result":{"workspace":{"workspace_id":"w-real","label":"td-f53c1d"}}}', stderr: '' },
      { stdout: '{"agentId":"review-1","workspaceId":"w-real","paneId":"pane-1"}', stderr: '' },
    ]);

    await spawnAgent(
      { role: 'reviewer', taskId: 'td-f53c1d', jjWorkspacePath: '/home/ch4d/dev/js/FlowForge', herdrWorkspaceLabel: 'td-f53c1d', command: { executable: 'pi', args: ['review'] }, label: 'review backend-ready baseline' },
      { config: defaultConfig, runner, env: {} },
    );

    const startArgs = runner.calls[2].args;
    expect(startArgs).not.toContain('cli:workspace:create');
    expect(startArgs[startArgs.indexOf('--workspace') + 1]).toBe('w-real');
    expect(startArgs[startArgs.indexOf('--cwd') + 1]).toBe('/home/ch4d/dev/js/FlowForge');
  });

  test('cleans up a newly created Herdr workspace if agent start fails', async () => {
    const runner = new FakeRunner([
      { stdout: '{"result":{"type":"workspace_list","workspaces":[]}}', stderr: '' },
      { stdout: '{"result":{"workspace":{"workspace_id":"w-cleanup"}}}', stderr: '' },
      new Error('agent placement failed'),
      { stdout: '', stderr: '' },
    ]);

    await expect(
      spawnAgent(
        { role: 'reviewer', taskId: 'td-f53c1d', jjWorkspacePath: '/home/ch4d/dev/js/FlowForge', herdrWorkspaceLabel: 'td-f53c1d', command: { executable: 'pi', args: ['review'] }, label: 'review backend-ready baseline' },
        { config: defaultConfig, runner, env: {} },
      ),
    ).rejects.toThrow('agent placement failed');

    expect(runner.calls.at(-1)).toEqual({ command: 'herdr', args: ['workspace', 'close', 'w-cleanup'], options: undefined });
  });

  test('multiple roles can target the same Herdr task workspace with different JJ cwd paths', async () => {
    const listOutput = '{"result":{"type":"workspace_list","workspaces":[{"workspace_id":"herdr-task-1","label":"url health demo"}]}}';
    const runner = new FakeRunner([
      { stdout: listOutput, stderr: '' },
      { stdout: '', stderr: '' },
      { stdout: '{"agentId":"impl-1","workspaceId":"herdr-task-1","paneId":"pane-1"}', stderr: '' },
      { stdout: listOutput, stderr: '' },
      { stdout: '', stderr: '' },
      { stdout: '{"agentId":"review-1","workspaceId":"herdr-task-1","paneId":"pane-2"}', stderr: '' },
    ]);

    await spawnAgent({ role: 'implementer', taskId: 'td-123', jjWorkspacePath: '/repo/ws/impl', herdrWorkspaceLabel: 'url health demo', command: { executable: 'pi', args: ['work'] }, label: 'impl-1' }, { config: defaultConfig, runner, env: {} });
    await spawnAgent({ role: 'reviewer', taskId: 'td-123', jjWorkspacePath: '/repo/ws/impl', herdrWorkspaceLabel: 'url health demo', command: { executable: 'pi', args: ['review'] }, label: 'review-1' }, { config: defaultConfig, runner, env: {} });

    expect(runner.calls[1].args).toEqual(['workspace', 'focus', 'herdr-task-1']);
    expect(runner.calls[4].args).toEqual(['workspace', 'focus', 'herdr-task-1']);
    expect(runner.calls[2].args).toContain('herdr-task-1');
    expect(runner.calls[5].args).toContain('herdr-task-1');
    expect(runner.calls[2].args[runner.calls[2].args.indexOf('--cwd') + 1]).toBe('/repo/ws/impl');
    expect(runner.calls[5].args[runner.calls[5].args.indexOf('--cwd') + 1]).toBe('/repo/ws/impl');
  });

  test('role prompts distinguish Herdr task group from JJ workspace isolation', () => {
    const prompt = buildRolePrompt({ role: 'implementer', taskId: 'td-123', jjWorkspacePath: '/repo/ws/td-123', herdrWorkspaceLabel: 'url health demo' });

    expect(prompt).toContain('Role: implementer');
    expect(prompt).toContain('Task ID: td-123');
    expect(prompt).toContain('Herdr task group: url health demo');
    expect(prompt).toContain('Assigned JJ workspace path: /repo/ws/td-123');
    expect(prompt).toContain('Denied actions');
    expect(prompt).toContain('Required handoff format');
  });

  test('implementer, tester, and reviewer prompts differ', () => {
    const base = { taskId: 'td-123', jjWorkspacePath: '/repo/ws/td-123', herdrWorkspaceLabel: 'url health demo' };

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
      { role: 'tester', jjWorkspacePath: '/repo/ws', herdrWorkspaceId: 'ws-2', herdrWorkspaceLabel: 'url health demo', command: { executable: 'pi', args: ['Run tests'] }, label: 'test-1' },
      { config: defaultConfig, runner },
    );

    expect(spawned).toEqual({ agentId: 'agent-7', workspaceId: 'ws-2', paneId: 'pane-9' });
  });
});

class FakeRunner implements CommandRunner {
  calls: Array<{ command: string; args: string[]; options?: { cwd?: string } }> = [];

  constructor(private responses: Array<{ stdout: string; stderr: string } | Error>) {}

  async run(command: string, args: string[], options?: { cwd?: string }): Promise<{ stdout: string; stderr: string }> {
    this.calls.push({ command, args, options });
    const response = this.responses.shift() ?? { stdout: '', stderr: '' };
    if (response instanceof Error) throw response;
    return response;
  }
}
