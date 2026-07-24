import { describe, expect, test } from 'bun:test';
import { createNodeCommandRunner, createWorkspace, isWorkspaceDirty, listWorkspaces, workspaceStatus, cleanupWorkspace, type CommandRunner } from '../workspace';
import { defaultConfig } from '../config';

describe('jj workspace lifecycle', () => {
  test('creates a task workspace with jj workspace add then jj new', async () => {
    const runner = new FakeRunner([
      { stdout: '', stderr: '' },
      { stdout: 'Working copy now at: abc123\n', stderr: '' },
    ]);

    const created = await createWorkspace(
      { taskId: 'td-123', role: 'implementer', baseRev: 'trunk()', name: 'td-123-impl' },
      { projectRoot: '/repo', config: defaultConfig, runner },
    );

    expect(runner.calls).toEqual([
      { command: 'jj', args: ['workspace', 'add', '/workspaces/td-123-impl', '-r', 'trunk()'], options: { cwd: '/repo' } },
      { command: 'jj', args: ['new', '-m', 'work: td-123 implementer'], options: { cwd: '/workspaces/td-123-impl' } },
    ]);
    expect(created).toEqual({ path: '/workspaces/td-123-impl', changeId: 'abc123', baseRev: 'trunk()' });
  });

  test('resolves base revision in target while creating output under workspace root', async () => {
    const runner = new FakeRunner([
      { stdout: '', stderr: '' },
      { stdout: 'Working copy now at: abc123\n', stderr: '' },
    ]);

    const created = await createWorkspace(
      { taskId: 'td-123', role: 'implementer', baseRev: '@', baseCwd: '/repo/target', name: 'td-123-impl' },
      { projectRoot: '/repo', config: defaultConfig, runner },
    );

    expect(runner.calls[0]).toEqual({
      command: 'jj', args: ['workspace', 'add', '/workspaces/td-123-impl', '-r', '@'], options: { cwd: '/repo/target' },
    });
    expect(created.path).toBe('/workspaces/td-123-impl');
  });

  test('lists workspaces through jj', async () => {
    const runner = new FakeRunner([{ stdout: 'default: abc /repo\nworker: def /workspaces/worker\n', stderr: '' }]);

    expect(await listWorkspaces({ projectRoot: '/repo', runner })).toEqual([
      { name: 'default', path: '/repo' },
      { name: 'worker', path: '/workspaces/worker' },
    ]);
  });

  test('recognizes clean and dirty JJ status output', () => {
    expect(isWorkspaceDirty('The working copy has no changes.\n')).toBe(false);
    expect(isWorkspaceDirty('Working copy changes:\nM src/a.ts\n')).toBe(true);
  });

  test('reads workspace status in target path', async () => {
    const runner = new FakeRunner([{ stdout: 'The working copy has no changes.\n', stderr: '' }]);

    expect(await workspaceStatus('/workspaces/worker', runner)).toContain('no changes');
    expect(runner.calls[0]).toEqual({ command: 'jj', args: ['status'], options: { cwd: '/workspaces/worker' } });
  });

  test('cleanup is guarded by role policy', async () => {
    const runner = new FakeRunner([{ stdout: '', stderr: '' }]);

    await expect(cleanupWorkspace('worker', 'implementer', { projectRoot: '/repo', config: defaultConfig, runner })).rejects.toThrow('manage workspaces');
    await cleanupWorkspace('worker', 'overseer', { projectRoot: '/repo', config: defaultConfig, runner });

    expect(runner.calls).toEqual([{ command: 'jj', args: ['workspace', 'forget', 'worker'], options: { cwd: '/repo' } }]);
  });

  test('node command runner executes commands and captures stdout', async () => {
    const runner = createNodeCommandRunner();

    const result = await runner.run(process.execPath, ['-e', 'console.log("ok")']);

    expect(result.stdout.trim()).toBe('ok');
    expect(result.stderr).toBe('');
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
