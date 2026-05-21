import { describe, expect, test } from 'bun:test';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createApprovalToken, assertCanRunExternalCommand, assertCanIntegrate, scanDiffForSecrets, touchesDeniedPath } from '../gates';
import { saveAgents } from '../state';
import { writeHandoff, type AgentHandoff } from '../handoff';

describe('integration gates', () => {
  test('detects denied paths', () => {
    expect(touchesDeniedPath(['src/a.ts'])).toEqual([]);
    expect(touchesDeniedPath(['.env', 'app/node_modules/pkg/index.js', '.jj/store'])).toEqual([
      '.env',
      'app/node_modules/pkg/index.js',
      '.jj/store',
    ]);
  });

  test('detects secret-looking strings in diffs', () => {
    expect(scanDiffForSecrets('+ token = "github_pat_123"\n+ key = "AKIAABCDEFGHIJKLMNOP"')).toEqual([
      'github_pat_',
      'AKIA[0-9A-Z]{16}',
    ]);
  });

  test('assertCanIntegrate returns all failures at once', async () => {
    const projectRoot = await makeTempDir();
    await writeHandoff(projectRoot, handoff({ changedFiles: ['/repo/ws/.env'], tests: [], risks: ['tests not run'] }));
    await saveAgents(projectRoot, [
      {
        agentId: 'impl-1',
        role: 'implementer',
        taskId: 'td-123',
        workspacePath: '/repo/ws',
        status: 'running',
        createdAt: '2026-05-21T00:00:00.000Z',
        updatedAt: '2026-05-21T00:00:00.000Z',
      },
    ]);

    const result = await assertCanIntegrate({
      projectRoot,
      taskId: 'td-123',
      agentId: 'impl-1',
      diffText: '+ secret = "sk-ant-abc"',
      hasConflicts: true,
      onIntegrationWorkspace: false,
    });

    expect(result.ok).toBe(false);
    expect(result.failures).toContain('worker workspace has unresolved conflicts');
    expect(result.failures).toContain('worker touched denied path: /repo/ws/.env');
    expect(result.failures).toContain('tests are not recorded or waived');
    expect(result.failures).toContain('diff contains possible secret: sk-ant-');
    expect(result.failures).toContain('current overseer is not on integration workspace');
  });

  test('allows integration when gates pass', async () => {
    const projectRoot = await makeTempDir();
    await writeHandoff(projectRoot, handoff());
    await saveAgents(projectRoot, [
      {
        agentId: 'impl-1',
        role: 'implementer',
        taskId: 'td-123',
        workspacePath: '/repo/ws',
        status: 'done',
        createdAt: '2026-05-21T00:00:00.000Z',
        updatedAt: '2026-05-21T00:00:00.000Z',
      },
    ]);

    const result = await assertCanIntegrate({ projectRoot, taskId: 'td-123', agentId: 'impl-1', diffText: '+ ok = true' });

    expect(result).toEqual({ ok: true, failures: [] });
  });

  test('external side effects require single-use overseer approval tokens', async () => {
    const projectRoot = await makeTempDir();
    const token = await createApprovalToken(projectRoot, {
      role: 'overseer',
      command: 'jj git push --bookmark feature/foo',
      revision: 'abc123',
      ttlMs: 60_000,
    });

    expect(await assertCanRunExternalCommand(projectRoot, 'overseer', 'jj git push --bookmark feature/foo', 'abc123', token)).toEqual({ ok: true });
    expect(await assertCanRunExternalCommand(projectRoot, 'overseer', 'jj git push --bookmark feature/foo', 'abc123', token)).toEqual({
      ok: false,
      reason: 'approval token not found',
    });
  });

  test('workers can never consume approval tokens for push actions', async () => {
    const projectRoot = await makeTempDir();
    const token = await createApprovalToken(projectRoot, {
      role: 'implementer',
      command: 'jj git push --bookmark feature/foo',
      revision: 'abc123',
      ttlMs: 60_000,
    });

    expect(await assertCanRunExternalCommand(projectRoot, 'implementer', 'jj git push --bookmark feature/foo', 'abc123', token)).toEqual({
      ok: false,
      reason: 'worker roles cannot run external side-effect commands',
    });
  });
});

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
    tests: [{ command: 'npm test', status: 'passed', evidence: '33 pass' }],
    risks: [],
    integrationNotes: 'Ready.',
    createdAt: '2026-05-21T00:00:00.000Z',
    ...overrides,
  };
}

async function makeTempDir(): Promise<string> {
  const dir = join(tmpdir(), `pi-overseer-${crypto.randomUUID()}`);
  await mkdir(dir, { recursive: true });
  return dir;
}
