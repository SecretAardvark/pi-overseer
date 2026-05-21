import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import type { OverseerRole } from './types';

export interface AgentHandoff {
  schemaVersion: 1;
  taskId: string;
  agentId: string;
  role: OverseerRole;
  workspacePath: string;
  status: 'ready_for_review' | 'blocked' | 'failed' | 'no_change';
  summary: string;
  changedFiles: string[];
  tests: Array<{
    command: string;
    status: 'passed' | 'failed' | 'not_run';
    evidence: string;
  }>;
  risks: string[];
  integrationNotes: string;
  createdAt: string;
}

export interface HandoffValidationResult {
  valid: boolean;
  errors: string[];
}

export function validateHandoff(handoff: AgentHandoff): HandoffValidationResult {
  const errors: string[] = [];

  if (!handoff.taskId?.trim()) errors.push('taskId is required');
  if (!handoff.agentId?.trim()) errors.push('agentId is required');
  if (!handoff.summary?.trim()) errors.push('summary is required');
  if (!handoff.workspacePath?.trim()) errors.push('workspacePath is required');

  if (handoff.status === 'ready_for_review' && handoff.tests.length === 0 && handoff.risks.length === 0) {
    errors.push('ready_for_review handoff requires tests or an explanation');
  }

  for (const file of handoff.changedFiles) {
    if (isOutsideWorkspace(handoff.workspacePath, file)) {
      errors.push(`changed file outside workspace: ${file}`);
    }
  }

  return { valid: errors.length === 0, errors };
}

export async function writeHandoff(projectRoot: string, handoff: AgentHandoff): Promise<void> {
  const validation = validateHandoff(handoff);
  if (!validation.valid) throw new Error(`Invalid handoff: ${validation.errors.join('; ')}`);

  const dir = join(projectRoot, '.pi', 'overseer', 'handoffs');
  await mkdir(dir, { recursive: true });
  await writeFile(handoffPath(projectRoot, handoff.taskId, handoff.agentId), JSON.stringify(handoff, null, 2));
}

export async function readHandoff(projectRoot: string, taskId: string, agentId: string): Promise<AgentHandoff> {
  return JSON.parse(await readFile(handoffPath(projectRoot, taskId, agentId), 'utf8')) as AgentHandoff;
}

function handoffPath(projectRoot: string, taskId: string, agentId: string): string {
  return join(projectRoot, '.pi', 'overseer', 'handoffs', `${taskId}-${agentId}.json`);
}

function isOutsideWorkspace(workspacePath: string, filePath: string): boolean {
  const rel = relative(workspacePath, filePath);
  return rel === '..' || rel.startsWith(`..${'/'}`) || rel.startsWith(`..${'\\'}`);
}
