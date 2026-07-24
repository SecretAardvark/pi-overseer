import { describe, expect, test } from 'bun:test';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { registerOverseerTools } from '../tools';
import { loadAgents, loadTasks, saveAgents } from '../state';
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
      { stdout: 'The working copy has no changes.\n', stderr: '' },
      { stdout: '/usr/bin/codex\n', stderr: '' },
      { stdout: '{"result":{"type":"workspace_list","workspaces":[]}}', stderr: '' },
      { stdout: '{"result":{"workspace_id":"herdr-task-1"}}', stderr: '' },
      { stdout: '{"agentId":"impl-1","workspaceId":"herdr-task-1","paneId":"pane-1"}', stderr: '' },
    ]);
    registerOverseerTools(pi as never, { runner, getRole: () => 'overseer', env: {} });

    const result = await pi.execute(
      'overseer_spawn_agent',
      { role: 'implementer', complexity: 'medium', taskId: 'td-123', jjWorkspacePath: '/repo/ws/impl', herdrWorkspaceLabel: 'url health demo', prompt: 'work', label: 'impl-1' },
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

  test('agent status refresh maps idle Herdr pane to done', async () => {
    const projectRoot = await makeTempDir();
    const pi = new FakePi();
    const runner = new FakeRunner([
      { stdout: '{"result":{"panes":[{"pane_id":"pane-review","workspace_id":"w-current","agent_status":"idle"}]}}', stderr: '' },
    ]);
    registerOverseerTools(pi as never, { runner, getRole: () => 'overseer', env: {} });
    await saveAgents(projectRoot, [
      {
        agentId: 'pane-review',
        role: 'reviewer',
        taskId: 'mock-overseer-spawn-test',
        workspacePath: '/home/ch4d/dev/js/FlowForge',
        jjWorkspacePath: '/home/ch4d/dev/js/FlowForge',
        herdrWorkspaceId: 'w-current',
        herdrPaneId: 'pane-review',
        status: 'running',
        createdAt: '2026-05-23T00:00:00.000Z',
        updatedAt: '2026-05-23T00:00:00.000Z',
      },
    ]);

    const result = await pi.execute('overseer_agent_status', {}, { cwd: projectRoot });

    expect(result.details.agents).toEqual([expect.objectContaining({ agentId: 'pane-review', status: 'done' })]);
    expect(await loadAgents(projectRoot)).toEqual([expect.objectContaining({ agentId: 'pane-review', status: 'done' })]);
  });

  test('overseer spawn inside Herdr records real pane/workspace ids from nested Herdr output', async () => {
    const projectRoot = await makeTempDir();
    const pi = new FakePi();
    const runner = new FakeRunner([
      { stdout: 'The working copy has no changes.\n', stderr: '' },
      { stdout: '/usr/bin/claude\n', stderr: '' },
      { stdout: '{"result":{"panes":[{"pane_id":"coordinator","focused":true,"workspace_id":"w-current"}]}}', stderr: '' },
      { stdout: '{"id":"cli:agent:start","result":{"agent":{"name":"mock overseer spawn test","pane_id":"pane-review","workspace_id":"w-current","agent_status":"working","cwd":"/home/ch4d/dev/js/FlowForge"}}}', stderr: '' },
    ]);
    registerOverseerTools(pi as never, { runner, getRole: () => 'overseer', env: { HERDR_ENV: '1' } });

    await pi.execute(
      'overseer_spawn_agent',
      { role: 'reviewer', complexity: 'medium', taskId: 'mock-overseer-spawn-test', workspacePath: '/home/ch4d/dev/js/FlowForge', label: 'mock overseer spawn test', prompt: 'report cwd' },
      { cwd: projectRoot },
    );

    expect(await loadAgents(projectRoot)).toEqual([
      expect.objectContaining({
        agentId: 'pane-review',
        role: 'reviewer',
        taskId: 'mock-overseer-spawn-test',
        jjWorkspacePath: '/home/ch4d/dev/js/FlowForge',
        herdrWorkspaceId: 'w-current',
        herdrPaneId: 'pane-review',
        status: 'running',
      }),
    ]);
  });

  test('spawn records adaptive selection and workspace metadata', async () => {
    const projectRoot = await makeTempDir();
    const pi = new FakePi();
    const runner = new FakeRunner([
      { stdout: 'The working copy has no changes.\n', stderr: '' },
      new Error('not found'),
      { stdout: '/usr/bin/pi\n', stderr: '' },
      { stdout: '{"result":{"workspaces":[]}}', stderr: '' },
      { stdout: '{"result":{"workspace_id":"w-1"}}', stderr: '' },
      { stdout: '{"agentId":"a-1","paneId":"p-1","workspaceId":"w-1"}', stderr: '' },
    ]);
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
    const tool = pi.tools.find((candidate) => candidate.name === 'overseer_spawn_agent');
    expect(tool.prepareArguments({ role: 'reviewer', prompt: 'review', label: 'r', jjWorkspacePath: '/repo' }).complexity).toBe('medium');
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
    const prepared = tool.prepareArguments ? tool.prepareArguments(params) : params;
    return tool.execute('call-1', prepared, undefined, undefined, { ...ctx, ui: { notify() {} } });
  }
}

class FakeRunner implements CommandRunner {
  calls: Array<{ command: string; args: string[]; options?: { cwd?: string } }> = [];
  constructor(private responses: Array<{ stdout: string; stderr: string } | Error> = []) {}

  async run(command: string, args: string[], options?: { cwd?: string }): Promise<{ stdout: string; stderr: string }> {
    this.calls.push({ command, args, options });
    const response = this.responses.shift() ?? { stdout: '', stderr: '' };
    if (response instanceof Error) throw response;
    return response;
  }
}

async function makeTempDir(): Promise<string> {
  const dir = join(tmpdir(), `pi-overseer-${crypto.randomUUID()}`);
  await mkdir(dir, { recursive: true });
  return dir;
}
