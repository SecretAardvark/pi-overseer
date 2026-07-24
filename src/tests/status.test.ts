import { describe, expect, test } from 'bun:test';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { buildStatusLine, buildWorkerWidget, refreshOverseerStatus } from '../status';
import { saveAgents } from '../state';

describe('overseer status UI', () => {
  test('builds compact footer status', () => {
    expect(buildStatusLine({ role: 'implementer', taskId: 'td-123', workspaceState: 'clean' })).toBe(
      'role: implementer | task: td-123 | workspace: clean',
    );
  });

  test('builds overseer worker widget table', () => {
    const lines = buildWorkerWidget([
      { agentId: 'impl-1', role: 'implementer', taskId: 'td-123', workspacePath: '../ws/td-123', harness: 'pi', model: 'openai-codex/gpt-5.6-luna', effort: 'medium', status: 'running', createdAt: 'now', updatedAt: 'now' },
      { agentId: 'test-1', role: 'tester', taskId: 'td-123', workspacePath: '../ws/td-123', status: 'failed', createdAt: 'now', updatedAt: 'now' },
    ]);

    expect(lines[0]).toContain('Agent');
    expect(lines[1]).toContain('impl-1');
    expect(lines[1]).toContain('pi/luna:medium');
    expect(lines[2]).toContain('test-1');
  });

  test('refresh sets footer and overseer widget', async () => {
    const cwd = await makeTempDir();
    await saveAgents(cwd, [
      { agentId: 'impl-1', role: 'implementer', taskId: 'td-123', workspacePath: '../ws/td-123', status: 'running', createdAt: 'now', updatedAt: 'now' },
    ]);
    const ui = new FakeUi();

    await refreshOverseerStatus({ cwd, ui: ui as never }, 'overseer');

    expect(ui.status.overseer).toContain('role: overseer');
    expect(ui.widget.overseer[1]).toContain('impl-1');
  });
});

class FakeUi {
  status: Record<string, string> = {};
  widget: Record<string, string[]> = {};

  setStatus(name: string, value: string) {
    this.status[name] = value;
  }

  setWidget(name: string, value: string[]) {
    this.widget[name] = value;
  }
}

async function makeTempDir(): Promise<string> {
  const dir = join(tmpdir(), `pi-overseer-${crypto.randomUUID()}`);
  await mkdir(dir, { recursive: true });
  return dir;
}
