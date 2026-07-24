import type { OverseerRole, WorkerWorkspaceMode } from './types';

export interface WorkspaceDecisionInput {
  role: Exclude<OverseerRole, 'overseer'>;
  mode: WorkerWorkspaceMode;
  mayEdit: boolean;
  dirty: boolean;
  activeMutatingOwner: boolean;
  independent: boolean;
}

export function validateWorkspaceRequest(
  input: Pick<WorkspaceDecisionInput, 'role' | 'mode' | 'mayEdit'>,
): void {
  if ((input.role === 'reviewer' || input.role === 'researcher') && input.mayEdit) {
    throw new Error(`${input.role} cannot edit`);
  }
  if (input.mode === 'shared' && input.role === 'tester' && input.mayEdit) {
    throw new Error('editing tester requires isolation');
  }
}

export function decideWorkspace(input: WorkspaceDecisionInput): { isolated: boolean; reason: string } {
  validateWorkspaceRequest(input);
  if (input.mode === 'isolated') return { isolated: true, reason: 'explicit isolated mode' };
  if (input.mode === 'shared') {
    if (input.mayEdit && input.activeMutatingOwner) throw new Error('target has an active mutating worker');
    return { isolated: false, reason: 'explicit shared mode' };
  }
  if (input.independent) return { isolated: true, reason: 'independent retry or review requested' };
  if (input.role === 'reviewer' || input.role === 'researcher' || !input.mayEdit) {
    return { isolated: false, reason: 'read-only worker' };
  }
  if (input.role === 'tester') return { isolated: true, reason: 'editing tester' };
  if (input.activeMutatingOwner) return { isolated: true, reason: 'target owned by active mutating worker' };
  if (input.dirty) return { isolated: true, reason: 'target has pre-existing changes' };
  return { isolated: false, reason: 'clean sequential implementer' };
}

export function nextWorkspaceName(taskId: string, role: OverseerRole, existing: string[]): string {
  const base = `${taskId}-${role}`.replace(/[^a-zA-Z0-9._-]/g, '-');
  if (!existing.includes(base)) return base;
  let suffix = 2;
  while (existing.includes(`${base}-${suffix}`)) suffix += 1;
  return `${base}-${suffix}`;
}
