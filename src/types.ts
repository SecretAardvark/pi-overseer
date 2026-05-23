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
}
