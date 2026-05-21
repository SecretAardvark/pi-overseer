import { describe, expect, test } from 'bun:test';
import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { defaultConfig } from '../config';
import { handleBashCommandPolicy } from '../command-policy';
import { assertCanIntegrate } from '../gates';
import { writeHandoff, type AgentHandoff } from '../handoff';
import { spawnAgent } from '../herdr';
import { appendAuditEvent, saveAgents } from '../state';
import { createWorkspace, type CommandRunner } from '../workspace';

describe('overseer end-to-end workflow', () => {
  test('happy path allows integration', async () => {
    const projectRoot = await makeTempDir();
    const runner = new FakeRunner([
      { stdout: '', stderr: '' },
      { stdout: 'Working copy now at: change-1\n', stderr: '' },
      { stdout: '{"agentId":"impl-1"}', stderr: '' },
    ]);

    const workspace = await createWorkspace(
      { taskId: 'td-123', role: 'implementer', baseRev: 'trunk()', name: 'td-123-impl' },
      { projectRoot, config: defaultConfig, runner },
    );
    const spawned = await spawnAgent(
      { role: 'implementer', taskId: 'td-123', workspacePath: workspace.path, prompt: 'work', label: 'impl-1' },
      { config: defaultConfig, runner },
    );
    await saveAgents(projectRoot, [
      { agentId: spawned.agentId, role: 'implementer', taskId: 'td-123', workspacePath: workspace.path, status: 'done', createdAt: now, updatedAt: now },
    ]);
    await writeHandoff(projectRoot, handoff({ workspacePath: workspace.path, changedFiles: [join(workspace.path, 'src/a.ts')] }));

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
