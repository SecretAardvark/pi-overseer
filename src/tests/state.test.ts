import { describe, expect, test } from 'bun:test';
import { mkdir, readFile, readdir, rename, rm, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import {
  appendAuditEvent,
  loadAgents,
  loadTasks,
  saveAgents,
  saveTasks,
  updateAgents,
  withStateLock,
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
      mayEdit: true,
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

  test('cross-process agent updates preserve both writers', async () => {
    const dir = await makeTempDir();
    const moduleUrl = pathToFileURL(join(import.meta.dir, '..', 'state.ts')).href;
    const child = (id: string) => Bun.spawn(['bun', '-e', `
      import { updateAgents, updateTasks } from ${JSON.stringify(moduleUrl)};
      await updateAgents(${JSON.stringify(dir)}, async (agents) => {
        await Bun.sleep(100);
        return [...agents, { agentId: ${JSON.stringify(id)}, role: 'implementer', workspacePath: '/repo', status: 'running', createdAt: 'now', updatedAt: 'now' }];
      });
      await updateTasks(${JSON.stringify(dir)}, async (tasks) => {
        await Bun.sleep(100);
        return [...tasks, { taskId: ${JSON.stringify(id)}, agentIds: [${JSON.stringify(id)}], integrationStatus: 'assigned', updatedAt: 'now' }];
      });
    `], { stderr: 'pipe' });

    const children = [child('one'), child('two')];
    expect(await Promise.all(children.map((process) => process.exited))).toEqual([0, 0]);
    expect((await loadAgents(dir)).map((agent) => agent.agentId).sort()).toEqual(['one', 'two']);
    expect((await loadTasks(dir)).map((task) => task.taskId).sort()).toEqual(['one', 'two']);
  });

  test('state lock wait is bounded while a live owner holds an old lock', async () => {
    const dir = await makeTempDir();
    let entered!: () => void;
    let release!: () => void;
    const acquired = new Promise<void>((resolve) => { entered = resolve; });
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const held = withStateLock(dir, async () => { entered(); await gate; });
    await acquired;

    await expect(withStateLock(dir, async () => undefined, { timeoutMs: 30, retryMs: 5, staleMs: 0 }))
      .rejects.toThrow('Timed out waiting for overseer state lock');
    release();
    await held;
  });

  test('state lock metadata is fully initialized at the instant the lock becomes visible', async () => {
    const dir = await makeTempDir();
    const lockPath = join(dir, '.pi', 'overseer', 'state.lock');

    await withStateLock(dir, async () => {
      expect(JSON.parse(await readFile(lockPath, 'utf8'))).toEqual(expect.objectContaining({
        pid: process.pid,
        createdAt: expect.any(Number),
        token: expect.any(String),
      }));
    });
    await expect(readFile(lockPath, 'utf8')).rejects.toThrow();
    expect((await readdir(join(dir, '.pi', 'overseer'))).filter((name) => name.includes('state.lock'))).toEqual([]);
  });

  test('a delayed claimant cannot delete a replacement live lock during cleanup', async () => {
    const dir = await makeTempDir();
    const lockPath = join(dir, '.pi', 'overseer', 'state.lock');
    const displacedPath = `${lockPath}.displaced`;
    let entered!: () => void;
    let release!: () => void;
    const acquired = new Promise<void>((resolve) => { entered = resolve; });
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const delayed = withStateLock(dir, async () => { entered(); await gate; });
    await acquired;

    await rename(lockPath, displacedPath);
    const replacement = { pid: process.pid, createdAt: Date.now(), token: 'replacement-live-owner' };
    await writeFile(lockPath, JSON.stringify(replacement));
    release();
    await delayed;

    expect(JSON.parse(await readFile(lockPath, 'utf8'))).toEqual(replacement);
    await rm(displacedPath, { force: true });
    await rm(lockPath, { force: true });
  });

  test('state lock safely recovers a stale lock owned by a dead process', async () => {
    const dir = await makeTempDir();
    const lockPath = join(dir, '.pi', 'overseer', 'state.lock');
    await mkdir(join(dir, '.pi', 'overseer'), { recursive: true });
    await writeFile(lockPath, JSON.stringify({ pid: 2147483647, createdAt: 0, token: 'dead' }));

    await withStateLock(dir, async () => saveAgents(dir, []), { timeoutMs: 100, retryMs: 5, staleMs: 0 });
    expect(await loadAgents(dir)).toEqual([]);
  });

  test('reclaims an old lock missing owner metadata despite an abandoned recovery directory', async () => {
    const dir = await makeTempDir();
    const lockPath = join(dir, '.pi', 'overseer', 'state.lock');
    await mkdir(join(dir, '.pi', 'overseer'), { recursive: true });
    await writeFile(lockPath, '');
    await mkdir(`${lockPath}.recovery`);
    await utimes(lockPath, new Date(0), new Date(0));

    await withStateLock(dir, async () => saveAgents(dir, []), { timeoutMs: 100, retryMs: 5, staleMs: 10 });
    expect(await loadAgents(dir)).toEqual([]);
  });

  test('reclaims an old lock with malformed owner metadata', async () => {
    const dir = await makeTempDir();
    const lockPath = join(dir, '.pi', 'overseer', 'state.lock');
    await mkdir(join(dir, '.pi', 'overseer'), { recursive: true });
    await writeFile(lockPath, '{broken');
    await utimes(lockPath, new Date(0), new Date(0));

    await withStateLock(dir, async () => undefined, { timeoutMs: 100, retryMs: 5, staleMs: 10 });
  });

  test('a live recovery guard flock excludes stale-lock recovery', async () => {
    const dir = await makeTempDir();
    const lockPath = join(dir, '.pi', 'overseer', 'state.lock');
    const guardPath = `${lockPath}.recovery-guard`;
    await mkdir(join(dir, '.pi', 'overseer'), { recursive: true });
    await writeFile(lockPath, JSON.stringify({ pid: 2147483647, createdAt: 0, token: 'dead' }));
    const guard = await holdFlock(guardPath);

    try {
      await expect(withStateLock(dir, async () => undefined, { timeoutMs: 30, retryMs: 5, staleMs: 0 }))
        .rejects.toThrow('Timed out waiting for overseer state lock');
      expect(JSON.parse(await readFile(lockPath, 'utf8')).token).toBe('dead');
    } finally {
      guard.stdin.end();
      expect(await guard.exited).toBe(0);
    }
  });

  test('normal recovery helper completion releases its flock', async () => {
    const dir = await makeTempDir();
    const lockPath = join(dir, '.pi', 'overseer', 'state.lock');
    const guardPath = `${lockPath}.recovery-guard`;
    await mkdir(join(dir, '.pi', 'overseer'), { recursive: true });
    await writeFile(lockPath, JSON.stringify({ pid: 2147483647, createdAt: 0, token: 'dead' }));

    await withStateLock(dir, async () => {
      expect(await tryFlock(guardPath)).toBe(0);
    }, { timeoutMs: 200, retryMs: 5, staleMs: 0 });
  });

  test('killing a flock helper releases the flock through kernel process cleanup', async () => {
    const dir = await makeTempDir();
    const guardPath = join(dir, 'recovery-guard');
    const guard = await holdFlock(guardPath);

    guard.kill();
    await guard.exited;

    expect(await tryFlock(guardPath)).toBe(0);
  });

  test('concurrent recovery calls serialize and leave no held recovery flock', async () => {
    const dir = await makeTempDir();
    const lockPath = join(dir, '.pi', 'overseer', 'state.lock');
    const guardPath = `${lockPath}.recovery-guard`;
    await mkdir(join(dir, '.pi', 'overseer'), { recursive: true });
    await writeFile(lockPath, JSON.stringify({ pid: 2147483647, createdAt: 0, token: 'dead' }));
    let operations = 0;

    await Promise.all(Array.from({ length: 4 }, () => withStateLock(dir, async () => {
      const before = operations;
      await Bun.sleep(5);
      operations = before + 1;
    }, { timeoutMs: 500, retryMs: 2, staleMs: 20 })));

    expect(operations).toBe(4);
    expect(await tryFlock(guardPath)).toBe(0);
    expect((await readdir(join(dir, '.pi', 'overseer'))).filter((name) => name.includes('.stale.'))).toEqual([]);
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

async function holdFlock(guardPath: string): Promise<ReturnType<typeof Bun.spawn>> {
  const guard = Bun.spawn([
    'sh', '-c', `exec 9>"$1"
flock --exclusive --nonblock 9 || exit $?
printf '\\001'
while IFS= read -r _; do :; done`,
    'test-flock-helper', guardPath,
  ], { stdin: 'pipe', stdout: 'pipe', stderr: 'inherit' });
  const reader = guard.stdout.getReader();
  try {
    const acknowledgment = await reader.read();
    expect(acknowledgment.done).toBe(false);
    expect(acknowledgment.value).toEqual(new Uint8Array([1]));
  } finally {
    reader.releaseLock();
  }
  return guard;
}

async function tryFlock(guardPath: string): Promise<number> {
  const contender = Bun.spawn(['flock', '--exclusive', '--nonblock', guardPath, 'true'], {
    stdin: 'ignore',
    stdout: 'ignore',
    stderr: 'ignore',
  });
  return contender.exited;
}

async function makeTempDir(): Promise<string> {
  const dir = join(tmpdir(), `pi-overseer-${crypto.randomUUID()}`);
  await mkdir(dir, { recursive: true });
  return dir;
}
