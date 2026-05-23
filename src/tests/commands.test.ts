import { describe, expect, test } from 'bun:test';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { registerOverseerCommands } from '../commands';
import { loadAgents, saveAgents } from '../state';

describe('overseer slash commands', () => {
  test('registers overseer commands', () => {
    const pi = new FakePi();

    registerOverseerCommands(pi as never);

    expect(Object.keys(pi.commands)).toEqual([
      'overseer',
      'overseer-spawn',
      'overseer-handoffs',
      'overseer-policy',
      'overseer-approve-external',
    ]);
  });

  test('/overseer dashboard activates policy and shows role/agents', async () => {
    const cwd = await makeTempDir();
    await saveAgents(cwd, [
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
    const pi = new FakePi();
    let activated = false;
    registerOverseerCommands(pi as never, { getRole: () => 'overseer', activatePolicy: () => (activated = true), isPolicyEnabled: () => activated });

    await pi.run('overseer', '', cwd);

    expect(activated).toBe(true);
    expect(pi.notifications.at(-1)?.message).toContain('policy: active');
    expect(pi.notifications.at(-1)?.message).toContain('role: overseer');
    expect(pi.notifications.at(-1)?.message).toContain('impl-1');
  });

  test('/overseer-spawn records spawned agent for overseer', async () => {
    const cwd = await makeTempDir();
    const pi = new FakePi();
    registerOverseerCommands(pi as never, { getRole: () => 'overseer' });

    await pi.run('overseer-spawn', 'implementer td-123', cwd);

    expect(await loadAgents(cwd)).toEqual([
      expect.objectContaining({ agentId: 'implementer-td-123', role: 'implementer', taskId: 'td-123', status: 'starting' }),
    ]);
  });

  test('/overseer-approve-external writes token only after confirmation', async () => {
    const cwd = await makeTempDir();
    const pi = new FakePi(true);
    registerOverseerCommands(pi as never, { getRole: () => 'overseer', getRevision: async () => 'abc123' });

    await pi.run('overseer-approve-external', 'jj git push --bookmark feature/foo', cwd);

    expect(pi.notifications.at(-1)?.message).toContain('approval token:');
  });
});

class FakePi {
  commands: Record<string, any> = {};
  notifications: Array<{ message: string; level: string }> = [];

  constructor(private confirmResult = false) {}

  registerCommand(name: string, command: any) {
    this.commands[name] = command;
  }

  async run(name: string, args: string, cwd: string) {
    await this.commands[name].handler(args, {
      cwd,
      ui: {
        notify: (message: string, level: string) => this.notifications.push({ message, level }),
        confirm: async () => this.confirmResult,
      },
    });
  }
}

async function makeTempDir(): Promise<string> {
  const dir = join(tmpdir(), `pi-overseer-${crypto.randomUUID()}`);
  await mkdir(dir, { recursive: true });
  return dir;
}
