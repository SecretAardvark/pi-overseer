import { describe, expect, test } from 'bun:test';
import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { defaultConfig } from '../config';
import { handleBashCommandPolicy } from '../command-policy';
import { dispatchWorker } from '../dispatch';
import { assertCanIntegrate } from '../gates';
import { writeHandoff, type AgentHandoff } from '../handoff';
import { appendAuditEvent, saveAgents } from '../state';
import type { CommandRunner } from '../workspace';

describe('overseer end-to-end workflow', () => {
  test('happy path allows integration', async () => {
    const projectRoot = await makeTempDir();
    const runner = new FakeRunner([
      { stdout: 'The working copy has no changes.\n', stderr: '' },
      { stdout: '/usr/bin/codex\n', stderr: '' },
      { stdout: '{"result":{"workspaces":[]}}', stderr: '' },
      { stdout: '{"result":{"workspace_id":"w-1"}}', stderr: '' },
      { stdout: '{"agentId":"impl-1","workspaceId":"w-1","paneId":"p-1"}', stderr: '' },
    ]);

    const dispatched = await dispatchWorker({
      role: 'implementer', complexity: 'medium', targetPath: projectRoot, workspaceMode: 'auto',
      mayEdit: true, independent: false, baseRev: '@', taskId: 'td-123', label: 'impl-1', prompt: 'work',
    }, { projectRoot, config: defaultConfig, runner, env: {}, agents: [] });
    expect(dispatched.selection).toEqual(expect.objectContaining({
      harness: 'codex', model: 'gpt-5.6-luna', effort: 'medium',
    }));
    expect(dispatched.workspace.isolated).toBe(false);
    await saveAgents(projectRoot, [
      { agentId: dispatched.spawned.agentId, role: 'implementer', taskId: 'td-123', workspacePath: dispatched.workspace.path, status: 'done', createdAt: now, updatedAt: now },
    ]);
    await writeHandoff(projectRoot, handoff({ workspacePath: dispatched.workspace.path, changedFiles: [join(dispatched.workspace.path, 'src/a.ts')] }));

    const result = await assertCanIntegrate({ projectRoot, taskId: 'td-123', agentId: 'impl-1', diffText: '+ ok = true' });

    expect(result).toEqual({ ok: true, failures: [] });
  });

  test('denied path handoff blocks integration with actionable message', async () => {
    const projectRoot = await makeTempDir();
    await saveAgents(projectRoot, [
      { agentId: 'impl-1', role: 'implementer', taskId: 'td-123', workspacePath: '/repo/ws', status: 'done', createdAt: now, updatedAt: now },
    ]);
    await writeHandoff(projectRoot, handoff({ changedFiles: ['/repo/ws/.env'] }));

    const result = await assertCanIntegrate({ projectRoot, taskId: 'td-123', agentId: 'impl-1' });

    expect(result.ok).toBe(false);
    expect(result.failures).toContain('worker touched denied path: /repo/ws/.env');
  });

  test('implementer denied push writes audit event', async () => {
    const projectRoot = await makeTempDir();

    const decision = await handleBashCommandPolicy({ projectRoot, role: 'implementer', command: 'jj git push --bookmark main' });
    if (!decision.allow) {
      await appendAuditEvent(projectRoot, { type: 'command_denied', role: 'implementer', command: 'jj git push --bookmark main', reason: decision.reason });
    }

    const audit = await readFile(join(projectRoot, '.pi', 'overseer', 'events.jsonl'), 'utf8');

    expect(decision.allow).toBe(false);
    expect(audit).toContain('command_denied');
    expect(audit).toContain('jj git push --bookmark main');
  });
});

const now = '2026-05-21T00:00:00.000Z';

function handoff(overrides: Partial<AgentHandoff> = {}): AgentHandoff {
  return {
    schemaVersion: 1,
    taskId: 'td-123',
    agentId: 'impl-1',
    role: 'implementer',
    workspacePath: '/repo/ws',
    status: 'ready_for_review',
    summary: 'Implemented feature',
    changedFiles: ['/repo/ws/src/a.ts'],
    tests: [{ command: 'npm test', status: 'passed', evidence: '46 pass' }],
    risks: [],
    integrationNotes: 'Ready.',
    createdAt: now,
    ...overrides,
  };
}

class FakeRunner implements CommandRunner {
  constructor(private responses: Array<{ stdout: string; stderr: string }>) {}

  async run(): Promise<{ stdout: string; stderr: string }> {
    return this.responses.shift() ?? { stdout: '', stderr: '' };
  }
}

async function makeTempDir(): Promise<string> {
  const dir = join(tmpdir(), `pi-overseer-${crypto.randomUUID()}`);
  await mkdir(dir, { recursive: true });
  return dir;
}
