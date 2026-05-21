import { describe, expect, test } from 'bun:test';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { registerOverseerTools } from '../tools';
import { loadAgents, loadTasks } from '../state';
import { defaultConfig } from '../config';
import type { CommandRunner } from '../workspace';

describe('overseer pi tools', () => {
  test('registers orchestration tools', () => {
    const pi = new FakePi();

    registerOverseerTools(pi as never, { runner: new FakeRunner(), getRole: () => 'overseer' });

    expect(pi.tools.map((tool) => tool.name)).toEqual([
      'overseer_create_workspace',
      'overseer_spawn_agent',
      'overseer_agent_status',
      'overseer_read_handoff',
      'overseer_record_test_run',
    ]);
  });

  test('non-overseer cannot spawn agents', async () => {
    const pi = new FakePi();
    registerOverseerTools(pi as never, { runner: new FakeRunner(), getRole: () => 'implementer' });

    const result = await pi.execute('overseer_spawn_agent', {
      role: 'implementer',
      taskId: 'td-123',
      jjWorkspacePath: '/repo/ws',
      prompt: 'work',
      label: 'impl-1',
    });

    expect(result.content[0].text).toContain('denied');
    expect(result.details.allow).toBe(false);
  });

  test('overseer can create workspace and records agent/task mapping', async () => {
    const projectRoot = await makeTempDir();
    const pi = new FakePi();
    const runner = new FakeRunner([
      { stdout: '', stderr: '' },
      { stdout: 'Working copy now at: change-1\n', stderr: '' },
    ]);
    registerOverseerTools(pi as never, { runner, getRole: () => 'overseer' });

    const result = await pi.execute(
      'overseer_create_workspace',
      { taskId: 'td-123', role: 'implementer', baseRev: 'trunk()', name: 'td-123-impl' },
      { cwd: projectRoot },
    );

    expect(result.details.path).toBe(join(projectRoot, '../workspaces/td-123-impl'));
    expect(await loadAgents(projectRoot)).toEqual([
      expect.objectContaining({ role: 'implementer', taskId: 'td-123', jjWorkspacePath: result.details.path, workspacePath: result.details.path, status: 'starting' }),
    ]);
    expect(await loadTasks(projectRoot)).toEqual([
      expect.objectContaining({ taskId: 'td-123', integrationStatus: 'assigned' }),
    ]);
  });

  test('overseer spawn groups role agents in shared Herdr task workspace while preserving JJ cwd', async () => {
    const projectRoot = await makeTempDir();
    const pi = new FakePi();
    const runner = new FakeRunner([
      { stdout: '{"result":{"type":"workspace_list","workspaces":[]}}', stderr: '' },
      { stdout: '{"result":{"workspace_id":"herdr-task-1"}}', stderr: '' },
      { stdout: '{"agentId":"impl-1","workspaceId":"herdr-task-1","paneId":"pane-1"}', stderr: '' },
    ]);
    registerOverseerTools(pi as never, { runner, getRole: () => 'overseer' });

    const result = await pi.execute(
      'overseer_spawn_agent',
      { role: 'implementer', taskId: 'td-123', jjWorkspacePath: '/repo/ws/impl', herdrWorkspaceLabel: 'url health demo', prompt: 'work', label: 'impl-1' },
      { cwd: projectRoot },
    );

    expect(result.details).toEqual(expect.objectContaining({ agentId: 'impl-1', workspaceId: 'herdr-task-1', paneId: 'pane-1' }));
    expect(await loadAgents(projectRoot)).toEqual([
      expect.objectContaining({ agentId: 'impl-1', taskId: 'td-123', jjWorkspacePath: '/repo/ws/impl', herdrWorkspaceId: 'herdr-task-1', herdrPaneId: 'pane-1' }),
    ]);
    expect(await loadTasks(projectRoot)).toEqual([
      expect.objectContaining({ taskId: 'td-123', herdrWorkspaceId: 'herdr-task-1', herdrWorkspaceLabel: 'url health demo' }),
    ]);
  });

  test('tester can record test runs', async () => {
    const projectRoot = await makeTempDir();
    const pi = new FakePi();
    registerOverseerTools(pi as never, { runner: new FakeRunner(), getRole: () => 'tester' });

    const result = await pi.execute(
      'overseer_record_test_run',
      { taskId: 'td-123', command: 'npm test', status: 'passed', evidence: '23 pass' },
      { cwd: projectRoot },
    );

    expect(result.details.recorded).toBe(true);
  });
});

class FakePi {
  tools: any[] = [];

  registerTool(tool: any) {
    this.tools.push(tool);
  }

  execute(name: string, params: unknown, ctx: { cwd: string } = { cwd: '/repo' }) {
    const tool = this.tools.find((candidate) => candidate.name === name);
    return tool.execute('call-1', params, undefined, undefined, { ...ctx, ui: { notify() {} } });
  }
}

class FakeRunner implements CommandRunner {
  constructor(private responses: Array<{ stdout: string; stderr: string }> = []) {}

  async run(): Promise<{ stdout: string; stderr: string }> {
    return this.responses.shift() ?? { stdout: '', stderr: '' };
  }
}

async function makeTempDir(): Promise<string> {
  const dir = join(tmpdir(), `pi-overseer-${crypto.randomUUID()}`);
  await mkdir(dir, { recursive: true });
  return dir;
}
