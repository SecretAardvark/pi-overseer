import { describe, expect, test } from 'bun:test';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { readHandoff, validateHandoff, writeHandoff, type AgentHandoff } from '../handoff';

describe('agent handoff schema', () => {
  test('accepts a valid handoff', () => {
    expect(validateHandoff(validHandoff())).toEqual({ valid: true, errors: [] });
  });

  test('rejects empty task ID and summary', () => {
    const handoff = validHandoff({ taskId: '', summary: '' });

    const result = validateHandoff(handoff);

    expect(result.valid).toBe(false);
    expect(result.errors).toContain('taskId is required');
    expect(result.errors).toContain('summary is required');
  });

  test('rejects ready handoff with no tests and no explanation', () => {
    const handoff = validHandoff({ tests: [], risks: [] });

    const result = validateHandoff(handoff);

    expect(result.valid).toBe(false);
    expect(result.errors).toContain('ready_for_review handoff requires tests or an explanation');
  });

  test('rejects changed files outside workspace', () => {
    const handoff = validHandoff({ changedFiles: ['/repo/ws/src/a.ts', '/repo/other/.env'] });

    const result = validateHandoff(handoff);

    expect(result.valid).toBe(false);
    expect(result.errors).toContain('changed file outside workspace: /repo/other/.env');
  });

  test('writes and reads handoff file by task and agent', async () => {
    const projectRoot = await makeTempDir();
    const handoff = validHandoff();

    await writeHandoff(projectRoot, handoff);

    expect(await readHandoff(projectRoot, 'td-123', 'impl-1')).toEqual(handoff);
  });
});

function validHandoff(overrides: Partial<AgentHandoff> = {}): AgentHandoff {
  return {
    schemaVersion: 1,
    taskId: 'td-123',
    agentId: 'impl-1',
    role: 'implementer',
    workspacePath: '/repo/ws',
    status: 'ready_for_review',
    summary: 'Implemented feature',
    changedFiles: ['/repo/ws/src/a.ts'],
    tests: [{ command: 'npm test', status: 'passed', evidence: '28 pass' }],
    risks: [],
    integrationNotes: 'Squash into integration branch.',
    createdAt: '2026-05-21T00:00:00.000Z',
    ...overrides,
  };
}

async function makeTempDir(): Promise<string> {
  const dir = join(tmpdir(), `pi-overseer-${crypto.randomUUID()}`);
  await mkdir(dir, { recursive: true });
  return dir;
}
