import { mkdir, readFile, rename, writeFile, appendFile, link, rm, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type { OverseerRole, WorkerComplexity, WorkerEffort, WorkerHarness } from './types';

export interface OverseerAgentRecord {
  agentId: string;
  role: OverseerRole;
  taskId?: string;
  /** @deprecated use jjWorkspacePath */
  workspacePath: string;
  jjWorkspacePath?: string;
  herdrWorkspaceId?: string;
  herdrPaneId?: string;
  mayEdit?: boolean;
  complexity?: WorkerComplexity;
  profile?: string;
  harness?: WorkerHarness;
  provider?: string;
  model?: string;
  effort?: WorkerEffort;
  selectionReason?: string;
  candidateRejections?: Array<{ profile: string; harness: WorkerHarness; reason: string }>;
  workspaceMode?: 'shared' | 'isolated';
  workspaceReason?: string;
  workspaceChangeId?: string;
  workspaceBaseRev?: string;
  launchError?: string;
  status: 'starting' | 'running' | 'blocked' | 'done' | 'failed';
  createdAt: string;
  updatedAt: string;
}

export interface OverseerTaskRecord {
  taskId: string;
  agentIds: string[];
  integrationStatus: 'unassigned' | 'assigned' | 'handoff_ready' | 'integrated' | 'rejected';
  herdrWorkspaceId?: string;
  herdrWorkspaceLabel?: string;
  updatedAt: string;
}

export interface AuditEvent {
  timestamp?: string;
  type: string;
  role?: OverseerRole;
  agentId?: string;
  taskId?: string;
  message?: string;
  details?: unknown;
  [key: string]: unknown;
}

export async function loadAgents(projectRoot: string): Promise<OverseerAgentRecord[]> {
  return readJsonFile<OverseerAgentRecord[]>(statePath(projectRoot, 'agents.json'), []);
}

export async function saveAgents(projectRoot: string, agents: OverseerAgentRecord[]): Promise<void> {
  await writeJsonAtomic(statePath(projectRoot, 'agents.json'), agents);
}

export async function loadTasks(projectRoot: string): Promise<OverseerTaskRecord[]> {
  return readJsonFile<OverseerTaskRecord[]>(statePath(projectRoot, 'tasks.json'), []);
}

export async function saveTasks(projectRoot: string, tasks: OverseerTaskRecord[]): Promise<void> {
  await writeJsonAtomic(statePath(projectRoot, 'tasks.json'), tasks);
}

export async function updateAgents(
  projectRoot: string,
  update: (agents: OverseerAgentRecord[]) => OverseerAgentRecord[] | Promise<OverseerAgentRecord[]>,
): Promise<OverseerAgentRecord[]> {
  return withStateLock(projectRoot, async () => {
    const agents = await update(await loadAgents(projectRoot));
    await saveAgents(projectRoot, agents);
    return agents;
  });
}

export async function updateTasks(
  projectRoot: string,
  update: (tasks: OverseerTaskRecord[]) => OverseerTaskRecord[] | Promise<OverseerTaskRecord[]>,
): Promise<OverseerTaskRecord[]> {
  return withStateLock(projectRoot, async () => {
    const tasks = await update(await loadTasks(projectRoot));
    await saveTasks(projectRoot, tasks);
    return tasks;
  });
}

interface StateLockOptions {
  timeoutMs?: number;
  retryMs?: number;
  staleMs?: number;
}

export async function withStateLock<T>(
  projectRoot: string,
  operation: () => Promise<T>,
  options: StateLockOptions = {},
): Promise<T> {
  const timeoutMs = options.timeoutMs ?? 2_000;
  const retryMs = options.retryMs ?? 20;
  const staleMs = options.staleMs ?? 30_000;
  const lockPath = statePath(projectRoot, 'state.lock');
  const token = crypto.randomUUID();
  const deadline = Date.now() + timeoutMs;
  await mkdir(dirname(lockPath), { recursive: true });
  const claimPath = `${lockPath}.${process.pid}.${crypto.randomUUID()}.tmp`;

  try {
    await writeFile(claimPath, JSON.stringify({ pid: process.pid, createdAt: Date.now(), token }));
    while (true) {
      try {
        await link(claimPath, lockPath);
        break;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
        await recoverDeadStateLock(lockPath, staleMs);
        if (Date.now() >= deadline) throw new Error(`Timed out waiting for overseer state lock after ${timeoutMs}ms`);
        await delay(retryMs);
      }
    }
  } finally {
    await rm(claimPath, { force: true });
  }

  try {
    return await operation();
  } finally {
    try {
      const owner = JSON.parse(await readFile(lockPath, 'utf8')) as { token?: string };
      if (owner.token === token) await rm(lockPath);
    } catch (error) {
      if (!['ENOENT', 'EISDIR'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
    }
  }
}

export async function appendAuditEvent(projectRoot: string, event: AuditEvent): Promise<void> {
  const fullEvent = {
    timestamp: event.timestamp ?? new Date().toISOString(),
    ...event,
  };
  const filePath = statePath(projectRoot, 'events.jsonl');
  await mkdir(dirname(filePath), { recursive: true });
  await appendFile(filePath, `${JSON.stringify(fullEvent)}\n`);
}

async function readJsonFile<T>(filePath: string, fallback: T): Promise<T> {
  try {
    return JSON.parse(await readFile(filePath, 'utf8')) as T;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return fallback;
    throw error;
  }
}

async function writeJsonAtomic(filePath: string, value: unknown): Promise<void> {
  await mkdir(dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${crypto.randomUUID()}.tmp`;
  await writeFile(tmpPath, JSON.stringify(value, null, 2));
  await rename(tmpPath, filePath);
}

async function recoverDeadStateLock(lockPath: string, staleMs: number): Promise<void> {
  await withRecoveryGuard(`${lockPath}.recovery-guard`, async () => {
    let owner: { pid?: number; createdAt?: number; token?: string } | undefined;
    try {
      owner = JSON.parse(await readFile(lockPath, 'utf8')) as typeof owner;
    } catch {
      try {
        owner = JSON.parse(await readFile(join(lockPath, 'owner.json'), 'utf8')) as typeof owner;
      } catch {}
    }

    const validOwner = owner
      && Number.isInteger(owner.pid)
      && typeof owner.createdAt === 'number'
      && Number.isFinite(owner.createdAt)
      && typeof owner.token === 'string';
    if (validOwner) {
      if (isProcessAlive(owner.pid!) || Date.now() - owner.createdAt! < staleMs) return;
    } else {
      try {
        const lock = await stat(lockPath);
        if (Date.now() - lock.mtimeMs < staleMs) return;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
        throw error;
      }
    }

    const tombstonePath = `${lockPath}.stale.${process.pid}.${crypto.randomUUID()}`;
    try {
      await rename(lockPath, tombstonePath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw error;
    }
    await rm(tombstonePath, { recursive: true, force: true });
  });
}

// The guard inode is intentionally persistent. The helper shell owns the flock on fd 9,
// so the kernel releases it on normal exit, abort, or process death.
async function withRecoveryGuard(guardPath: string, operation: () => Promise<void>): Promise<void> {
  const guard = Bun.spawn([
    'sh',
    '-c',
    `exec 9>"$1"
flock --exclusive --nonblock 9 || exit $?
printf '\\001'
while IFS= read -r _; do :; done`,
    'recovery-guard',
    guardPath,
  ], { stdin: 'pipe', stdout: 'pipe', stderr: 'ignore' });
  const reader = guard.stdout.getReader();

  try {
    const acknowledgment = await reader.read();
    const acquired = !acknowledgment.done
      && acknowledgment.value.length === 1
      && acknowledgment.value[0] === 1;
    if (acquired) await operation();
  } finally {
    try {
      guard.stdin.end();
    } catch {
      guard.kill();
    }
    try {
      await reader.cancel();
    } catch {}
    reader.releaseLock();
    await guard.exited;
  }
}

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== 'ESRCH';
  }
}

function statePath(projectRoot: string, fileName: string): string {
  return join(projectRoot, '.pi', 'overseer', fileName);
}
