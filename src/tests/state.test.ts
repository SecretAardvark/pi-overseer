import { describe, expect, test } from 'bun:test';
import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  appendAuditEvent,
  loadAgents,
  loadTasks,
  saveAgents,
  saveTasks,
  type OverseerAgentRecord,
  type OverseerTaskRecord,
} from '../state';

describe('overseer state store', () => {
  test('agent and task records survive reload', async () => {
    const dir = await makeTempDir();
    const agent: OverseerAgentRecord = {
      agentId: 'impl-1',
      role: 'implementer',
      taskId: 'td-123',
      workspacePath: '/tmp/ws',
      complexity: 'medium',
      profile: 'pi-luna-medium',
      harness: 'pi',
      model: 'openai-codex/gpt-5.6-luna',
      effort: 'medium',
      workspaceMode: 'shared',
      status: 'running',
      createdAt: '2026-05-21T00:00:00.000Z',
      updatedAt: '2026-05-21T00:00:00.000Z',
    };
    const task: OverseerTaskRecord = {
      taskId: 'td-123',
      agentIds: ['impl-1'],
      integrationStatus: 'assigned',
      updatedAt: '2026-05-21T00:00:00.000Z',
    };

    await saveAgents(dir, [agent]);
    await saveTasks(dir, [task]);

    expect(await loadAgents(dir)).toEqual([agent]);
    expect(await loadTasks(dir)).toEqual([task]);
  });

  test('missing state files load as empty arrays', async () => {
    const dir = await makeTempDir();

    expect(await loadAgents(dir)).toEqual([]);
    expect(await loadTasks(dir)).toEqual([]);
  });

  test('save uses temp file then rename without leaving temp file', async () => {
    const dir = await makeTempDir();

    await saveAgents(dir, []);

    expect(await readFile(join(dir, '.pi', 'overseer', 'agents.json'), 'utf8')).toBe('[]');
    await expect(readFile(join(dir, '.pi', 'overseer', 'agents.json.tmp'), 'utf8')).rejects.toThrow();
  });

  test('appends JSONL audit events with required fields', async () => {
    const dir = await makeTempDir();

    await appendAuditEvent(dir, {
      type: 'command_denied',
      role: 'implementer',
      agentId: 'impl-1',
      taskId: 'td-123',
      message: 'push denied',
      details: { command: 'jj git push' },
    });

    const content = await readFile(join(dir, '.pi', 'overseer', 'events.jsonl'), 'utf8');
    const event = JSON.parse(content.trim());
    expect(event.timestamp).toBeString();
    expect(event.type).toBe('command_denied');
    expect(event.role).toBe('implementer');
    expect(event.agentId).toBe('impl-1');
    expect(event.taskId).toBe('td-123');
    expect(event.message).toBe('push denied');
    expect(event.details.command).toBe('jj git push');
  });
});

async function makeTempDir(): Promise<string> {
  const dir = join(tmpdir(), `pi-overseer-${crypto.randomUUID()}`);
  await mkdir(dir, { recursive: true });
  return dir;
}
