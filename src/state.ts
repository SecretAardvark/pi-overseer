import { mkdir, readFile, rename, writeFile, appendFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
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
  const tmpPath = `${filePath}.tmp`;
  await writeFile(tmpPath, JSON.stringify(value, null, 2));
  await rename(tmpPath, filePath);
}

function statePath(projectRoot: string, fileName: string): string {
  return join(projectRoot, '.pi', 'overseer', fileName);
}
