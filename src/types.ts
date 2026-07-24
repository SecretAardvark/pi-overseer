export type OverseerRole = 'overseer' | 'implementer' | 'tester' | 'reviewer' | 'researcher';

export type CommandDecision =
  | { allow: true; reason?: string }
  | { allow: false; reason: string; requiresOverride?: boolean; requiresHumanApproval?: boolean };

export interface RolePolicy {
  role: OverseerRole;
  allowedCommands: string[];
  deniedCommands: string[];
  writableRoots: string[];
  allowedTdActions: string[];
  canPush: boolean;
  canApproveTasks: boolean;
  canManageWorkspaces: boolean;
  requiresHumanApprovalForExternalEffects: boolean;
}

export type WorkerComplexity = 'low' | 'medium' | 'high';
export type WorkerHarness = 'pi' | 'codex' | 'claude' | 'hermes';
export type WorkerEffort = 'off' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';
export type WorkerWorkspaceMode = 'auto' | 'shared' | 'isolated';

export interface WorkerProfile {
  harness: WorkerHarness;
  model?: string;
  provider?: string;
  effort: WorkerEffort;
}

export interface WorkerSelectionConfig {
  executables: Record<WorkerHarness, string>;
  profiles: Record<string, WorkerProfile>;
  assignments: Record<Exclude<OverseerRole, 'overseer'>, Record<WorkerComplexity, string[]>>;
  workspace: { defaultMode: WorkerWorkspaceMode; baseRev: string };
}

export interface OverseerConfig {
  version: 1;
  defaultRole: OverseerRole;
  enabledByDefault: boolean;
  roles: Record<OverseerRole, RolePolicy>;
  herdr: {
    command: string;
  };
  jj: {
    workspaceRoot: string;
    integrationBookmark: string;
  };
  td: {
    command: string;
  };
  workerSelection: WorkerSelectionConfig;
}
