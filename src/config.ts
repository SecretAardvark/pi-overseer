import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { OverseerConfig, OverseerRole, RolePolicy } from './types';

export const overseerRoles = ['overseer', 'implementer', 'tester', 'reviewer', 'researcher'] as const;
const roleSet = new Set<string>(overseerRoles);

export const defaultConfig: OverseerConfig = {
  version: 1,
  defaultRole: 'overseer',
  enabledByDefault: false,
  roles: {
    overseer: {
      role: 'overseer',
      allowedCommands: ['*'],
      deniedCommands: [],
      writableRoots: ['.'],
      allowedTdActions: ['*'],
      canPush: true,
      canApproveTasks: true,
      canManageWorkspaces: true,
      requiresHumanApprovalForExternalEffects: true,
    },
    implementer: {
      role: 'implementer',
      allowedCommands: ['npm test *', 'npm run *', 'pnpm test *', 'bun test *', 'jj status', 'jj diff', 'jj log *', 'td log *', 'td handoff *'],
      deniedCommands: ['git push *', 'jj git push *', 'td approve *', 'td close *', 'gh pr merge *', 'gh repo delete *'],
      writableRoots: ['.'],
      allowedTdActions: ['log', 'handoff', 'current', 'context'],
      canPush: false,
      canApproveTasks: false,
      canManageWorkspaces: false,
      requiresHumanApprovalForExternalEffects: true,
    },
    tester: {
      role: 'tester',
      allowedCommands: ['npm test *', 'npm run test*', 'pnpm test *', 'bun test *', 'jj status', 'jj diff', 'td log *'],
      deniedCommands: ['git push *', 'jj git push *', 'td approve *', 'td close *', 'gh pr merge *'],
      writableRoots: [],
      allowedTdActions: ['log', 'current'],
      canPush: false,
      canApproveTasks: false,
      canManageWorkspaces: false,
      requiresHumanApprovalForExternalEffects: true,
    },
    reviewer: {
      role: 'reviewer',
      allowedCommands: ['jj status', 'jj diff *', 'jj show *', 'jj log *', 'td context *', 'td log *'],
      deniedCommands: ['git push *', 'jj git push *', 'td approve *', 'td close *', 'gh pr merge *'],
      writableRoots: [],
      allowedTdActions: ['log', 'current', 'context'],
      canPush: false,
      canApproveTasks: false,
      canManageWorkspaces: false,
      requiresHumanApprovalForExternalEffects: true,
    },
    researcher: {
      role: 'researcher',
      allowedCommands: ['rg *', 'find *', 'ls *', 'jj status', 'jj log *', 'td context *', 'td log *'],
      deniedCommands: ['git push *', 'jj git push *', 'td approve *', 'td close *', 'gh pr merge *'],
      writableRoots: [],
      allowedTdActions: ['log', 'current', 'context'],
      canPush: false,
      canApproveTasks: false,
      canManageWorkspaces: false,
      requiresHumanApprovalForExternalEffects: true,
    },
  },
  herdr: { command: 'herdr' },
  jj: { workspaceRoot: '../workspaces', integrationBookmark: 'main' },
  td: { command: 'td' },
};

export async function loadConfig(projectRoot: string): Promise<OverseerConfig> {
  const path = join(projectRoot, '.pi', 'overseer', 'config.json');
  let overlay: unknown;

  try {
    overlay = JSON.parse(await readFile(path, 'utf8'));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return cloneConfig(defaultConfig);
    throw error;
  }

  return mergeConfig(overlay);
}

function mergeConfig(overlay: unknown): OverseerConfig {
  if (!isObject(overlay)) return cloneConfig(defaultConfig);

  const config = cloneConfig(defaultConfig);

  if ('defaultRole' in overlay) {
    config.defaultRole = parseRole(overlay.defaultRole);
  }
  if ('enabledByDefault' in overlay) {
    config.enabledByDefault = Boolean(overlay.enabledByDefault);
  }

  if (isObject(overlay.herdr)) config.herdr = { ...config.herdr, ...overlay.herdr };
  if (isObject(overlay.jj)) config.jj = { ...config.jj, ...overlay.jj };
  if (isObject(overlay.td)) config.td = { ...config.td, ...overlay.td };

  if (isObject(overlay.roles)) {
    for (const [roleName, roleOverlay] of Object.entries(overlay.roles)) {
      const role = parseRole(roleName);
      if (!isObject(roleOverlay)) continue;
      config.roles[role] = { ...config.roles[role], ...roleOverlay, role } as RolePolicy;
      validateRolePolicy(config.roles[role]);
    }
  }

  return config;
}

function parseRole(value: unknown): OverseerRole {
  if (typeof value === 'string' && roleSet.has(value)) return value as OverseerRole;
  throw new Error(`Invalid overseer role: ${String(value)}`);
}

function validateRolePolicy(policy: RolePolicy): void {
  parseRole(policy.role);
}

function cloneConfig(config: OverseerConfig): OverseerConfig {
  return JSON.parse(JSON.stringify(config)) as OverseerConfig;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
