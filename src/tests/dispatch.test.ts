import { describe, expect, test } from 'bun:test';
import { defaultConfig } from '../config';
import { DispatchError, dispatchWorker, type DispatchWorkerRequest, type DispatchWorkspace } from '../dispatch';
import type { CommandRunner } from '../workspace';

interface Step { command: string; startsWith: string; stdout?: string; error?: string }

class ScriptedRunner implements CommandRunner {
  calls: Array<{ command: string; args: string[]; options?: { cwd?: string } }> = [];
  constructor(private steps: Step[]) {}
  async run(command: string, args: string[], options?: { cwd?: string }) {
    this.calls.push({ command, args, options });
    const step = this.steps.shift();
    if (!step || step.command !== command || !args.join(' ').startsWith(step.startsWith)) {
      throw new Error(`unexpected command: ${command} ${args.join(' ')}`);
    }
    if (step.error) throw new Error(step.error);
    return { stdout: step.stdout ?? '', stderr: '' };
  }
}

const request = (overrides: Partial<DispatchWorkerRequest> = {}): DispatchWorkerRequest => ({
  role: 'implementer', complexity: 'medium', targetPath: '/repo', workspaceMode: 'auto', mayEdit: true,
  independent: false, baseRev: '@', taskId: 'td-123', label: 'impl', prompt: 'work', ...overrides,
});

const context = (runner: CommandRunner) => ({ projectRoot: '/repo', config: defaultConfig, runner, env: {}, agents: [] });

describe('worker dispatch', () => {
  test('rejects incompatible edit access before touching JJ', async () => {
    const runner = new ScriptedRunner([]);
    await expect(dispatchWorker(request({ role: 'reviewer', mayEdit: true }), context(runner)))
      .rejects.toThrow('reviewer cannot edit');
    expect(runner.calls).toHaveLength(0);
  });

  test('rejects unsupported exact harness effort before touching JJ', async () => {
    const runner = new ScriptedRunner([]);
    await expect(dispatchWorker(request({ harness: 'claude', model: 'opus', effort: 'off' }), context(runner)))
      .rejects.toThrow('Claude does not support effort off');
    expect(runner.calls).toHaveLength(0);
  });

  test('rejects an invalid model-only primary override before touching JJ', async () => {
    const runner = new ScriptedRunner([]);
    const config = structuredClone(defaultConfig);
    config.workerSelection.profiles['claude-opus-high'].effort = 'off';
    await expect(dispatchWorker(
      request({ role: 'reviewer', complexity: 'high', mayEdit: false, model: 'custom-opus' }),
      { ...context(runner), config },
    )).rejects.toThrow('Claude does not support effort off');
    expect(runner.calls).toHaveLength(0);
  });

  test('rejects an unsupported effort-only primary override without falling back or touching JJ', async () => {
    const runner = new ScriptedRunner([]);
    await expect(dispatchWorker(
      request({ role: 'reviewer', complexity: 'high', mayEdit: false, effort: 'off' }),
      context(runner),
    )).rejects.toThrow('Claude does not support effort off');
    expect(runner.calls).toHaveLength(0);
  });

  test('preflight rejects an invalid default candidate and launches the valid fallback', async () => {
    const runner = new ScriptedRunner([
      { command: 'jj', startsWith: 'status', stdout: 'The working copy has no changes.\n' },
      { command: 'which', startsWith: 'pi', stdout: '/usr/bin/pi\n' },
      { command: 'herdr', startsWith: 'workspace list', stdout: '{"result":{"workspaces":[]}}' },
      { command: 'herdr', startsWith: 'workspace create', stdout: '{"result":{"workspace_id":"w-1"}}' },
      { command: 'herdr', startsWith: 'agent start', stdout: '{"agentId":"a-1","paneId":"p-1","workspaceId":"w-1"}' },
    ]);
    const config = structuredClone(defaultConfig);
    config.workerSelection.profiles['claude-opus-high'].effort = 'off';
    const result = await dispatchWorker(
      request({ role: 'reviewer', complexity: 'high', mayEdit: false }),
      { ...context(runner), config },
    );
    expect(result.selection.profile).toBe('pi-sol-high');
    expect(result.rejections).toEqual([expect.objectContaining({
      profile: 'claude-opus-high', reason: 'Claude does not support effort off',
    })]);
    expect(runner.calls.some((call) => call.command === 'which' && call.args[0] === 'claude')).toBe(false);
  });

  test('creates no resources when every default candidate fails preflight', async () => {
    const runner = new ScriptedRunner([]);
    const config = structuredClone(defaultConfig);
    config.workerSelection.profiles['claude-opus-high'].effort = 'off';
    config.workerSelection.profiles['pi-sol-high'].harness = 'claude';
    config.workerSelection.profiles['pi-sol-high'].effort = 'minimal';
    await expect(dispatchWorker(
      request({ role: 'reviewer', complexity: 'high', mayEdit: false }),
      { ...context(runner), config },
    )).rejects.toMatchObject({ rejections: [
      expect.objectContaining({ profile: 'claude-opus-high' }),
      expect.objectContaining({ profile: 'pi-sol-high' }),
    ] });
    expect(runner.calls).toHaveLength(0);
  });

  test('legacy implementer owns canonical target aliases as a mutating worker', async () => {
    const runner = new ScriptedRunner([
      { command: 'jj', startsWith: 'status', stdout: 'The working copy has no changes.\n' },
    ]);
    const ctx = context(runner);
    ctx.agents = [{
      agentId: 'legacy-impl', role: 'implementer', workspacePath: '/repo', status: 'running',
      createdAt: 'now', updatedAt: 'now',
    }];
    await expect(dispatchWorker(request({ targetPath: '/repo/child/..', workspaceMode: 'shared' }), ctx))
      .rejects.toThrow('target has an active mutating worker');
  });

  test('read-only active worker does not claim mutating ownership', async () => {
    const runner = new ScriptedRunner([
      { command: 'jj', startsWith: 'status', stdout: 'The working copy has no changes.\n' },
      { command: 'which', startsWith: 'codex', stdout: '/usr/bin/codex\n' },
      { command: 'herdr', startsWith: 'workspace list', stdout: '{"result":{"workspaces":[]}}' },
      { command: 'herdr', startsWith: 'workspace create', stdout: '{"result":{"workspace_id":"w-1"}}' },
      { command: 'herdr', startsWith: 'agent start', stdout: '{"agentId":"a-1","paneId":"p-1","workspaceId":"w-1"}' },
    ]);
    const ctx = context(runner);
    ctx.agents = [{
      agentId: 'test-1', role: 'tester', workspacePath: '/repo', mayEdit: false, status: 'running',
      createdAt: 'now', updatedAt: 'now',
    }];
    const result = await dispatchWorker(request(), ctx);
    expect(result.workspace.isolated).toBe(false);
  });

  test('medium implementer falls back from missing Codex to pi Luna', async () => {
    const runner = new ScriptedRunner([
      { command: 'jj', startsWith: 'status', stdout: 'The working copy has no changes.\n' },
      { command: 'which', startsWith: 'codex', error: 'not found' },
      { command: 'which', startsWith: 'pi', stdout: '/usr/bin/pi\n' },
      { command: 'herdr', startsWith: 'workspace list', stdout: '{"result":{"workspaces":[]}}' },
      { command: 'herdr', startsWith: 'workspace create', stdout: '{"result":{"workspace_id":"w-1"}}' },
      { command: 'herdr', startsWith: 'agent start', stdout: '{"agentId":"a-1","paneId":"p-1","workspaceId":"w-1"}' },
    ]);
    const result = await dispatchWorker(request(), context(runner));
    expect(result.selection.harness).toBe('pi');
    expect(result.rejections).toEqual([expect.objectContaining({ profile: 'codex-luna-medium', reason: expect.stringContaining('not available') })]);
    expect(result.workspace.isolated).toBe(false);
  });

  test('dirty implementer creates an isolated workspace from @', async () => {
    const runner = new ScriptedRunner([
      { command: 'jj', startsWith: 'status', stdout: 'Working copy changes:\nM src/a.ts\n' },
      { command: 'jj', startsWith: 'workspace list', stdout: 'default: abc /repo\n' },
      { command: 'jj', startsWith: 'workspace add', stdout: '' },
      { command: 'jj', startsWith: 'new', stdout: 'Working copy now at: newid\n' },
      { command: 'which', startsWith: 'pi', stdout: '/usr/bin/pi\n' },
      { command: 'herdr', startsWith: 'workspace list', stdout: '{"result":{"workspaces":[]}}' },
      { command: 'herdr', startsWith: 'workspace create', stdout: '{"result":{"workspace_id":"w-1"}}' },
      { command: 'herdr', startsWith: 'agent start', stdout: '{"agentId":"a-1","paneId":"p-1","workspaceId":"w-1"}' },
    ]);
    const result = await dispatchWorker(request({ complexity: 'low' }), context(runner));
    expect(result.workspace).toEqual(expect.objectContaining({ isolated: true, reason: 'target has pre-existing changes', baseRev: '@' }));
    expect(runner.calls.some((call) => call.command === 'jj' && call.args.slice(0, 2).join(' ') === 'workspace add')).toBe(true);
  });

  test('reports durable workspace and pane lifecycle events', async () => {
    const runner = new ScriptedRunner([
      { command: 'jj', startsWith: 'status', stdout: 'The working copy has no changes.\n' },
      { command: 'jj', startsWith: 'workspace list', stdout: 'default: abc /repo\n' },
      { command: 'jj', startsWith: 'workspace add', stdout: '' },
      { command: 'jj', startsWith: 'new', stdout: 'Working copy now at: newid\n' },
      { command: 'which', startsWith: 'pi', stdout: '/usr/bin/pi\n' },
      { command: 'herdr', startsWith: 'workspace list', stdout: '{"result":{"workspaces":[]}}' },
      { command: 'herdr', startsWith: 'workspace create', stdout: '{"result":{"workspace_id":"w-1"}}' },
      { command: 'herdr', startsWith: 'agent start', stdout: '{"agentId":"a-1","paneId":"p-1","workspaceId":"w-1"}' },
    ]);
    const events: string[] = [];
    await dispatchWorker(request({ complexity: 'low', workspaceMode: 'isolated' }), {
      ...context(runner),
      lifecycle: {
        onWorkspacePrepared(workspace) {
          events.push(`workspace:${workspace.changeId}`);
        },
        onAgentSpawned(spawned) {
          events.push(`spawned:${spawned.agentId}`);
        },
      },
    });
    expect(events).toEqual(['workspace:undefined', 'spawned:a-1']);
  });

  test('records an isolated workspace before jj new fails and does not clean it up', async () => {
    const runner = new ScriptedRunner([
      { command: 'jj', startsWith: 'status', stdout: 'The working copy has no changes.\n' },
      { command: 'jj', startsWith: 'workspace list', stdout: 'default: abc /repo\n' },
      { command: 'jj', startsWith: 'workspace add', stdout: '' },
      { command: 'jj', startsWith: 'new', error: 'new failed' },
    ]);
    const workspaces: DispatchWorkspace[] = [];

    await expect(dispatchWorker(request({ workspaceMode: 'isolated', baseRev: '@-' }), {
      ...context(runner),
      lifecycle: { onWorkspacePrepared(workspace) { workspaces.push(workspace); } },
    })).rejects.toThrow('new failed');

    expect(workspaces).toEqual([expect.objectContaining({
      path: expect.any(String), baseRev: '@-', isolated: true, reason: 'explicit isolated mode',
    })]);
    expect(runner.calls.some((call) => call.args.includes('forget'))).toBe(false);
  });

  test('total launch failure returns retained workspace metadata', async () => {
    const runner = new ScriptedRunner([
      { command: 'jj', startsWith: 'status', stdout: 'The working copy has no changes.\n' },
      { command: 'jj', startsWith: 'workspace list', stdout: 'default: abc /repo\n' },
      { command: 'jj', startsWith: 'workspace add', stdout: '' },
      { command: 'jj', startsWith: 'new', stdout: 'Working copy now at: newid\n' },
      { command: 'which', startsWith: 'codex', error: 'not found' },
      { command: 'which', startsWith: 'pi', error: 'not found' },
    ]);
    try {
      await dispatchWorker(request({ workspaceMode: 'isolated' }), context(runner));
      throw new Error('expected dispatch failure');
    } catch (error) {
      expect(error).toBeInstanceOf(DispatchError);
      expect(error).toMatchObject({ workspace: expect.objectContaining({ isolated: true, path: expect.any(String) }), rejections: expect.any(Array) });
    }
    expect(runner.calls.some((call) => call.args.includes('forget'))).toBe(false);
  });
});
