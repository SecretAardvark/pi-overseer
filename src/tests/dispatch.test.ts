import { describe, expect, test } from 'bun:test';
import { defaultConfig } from '../config';
import { DispatchError, dispatchWorker, type DispatchWorkerRequest } from '../dispatch';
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
