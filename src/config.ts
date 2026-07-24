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
      allowedCommands: ['npm test *', 'npm run *', 'pnpm test *', 'bun test *', 'jj status', 'jj diff', 'jj log *', 'td *'],
      deniedCommands: ['git push *', 'jj git push *', 'td close *', 'gh pr merge *', 'gh repo delete *'],
      writableRoots: ['.'],
      allowedTdActions: ['*'],
      canPush: false,
      canApproveTasks: false,
      canManageWorkspaces: false,
      requiresHumanApprovalForExternalEffects: true,
    },
    tester: {
      role: 'tester',
      allowedCommands: ['npm test *', 'npm run test*', 'pnpm test *', 'bun test *', 'jj status', 'jj diff', 'td *'],
      deniedCommands: ['git push *', 'jj git push *', 'td close *', 'gh pr merge *'],
      writableRoots: [],
      allowedTdActions: ['*'],
      canPush: false,
      canApproveTasks: false,
      canManageWorkspaces: false,
      requiresHumanApprovalForExternalEffects: true,
    },
    reviewer: {
      role: 'reviewer',
      allowedCommands: ['jj status', 'jj diff *', 'jj show *', 'jj log *', 'td *'],
      deniedCommands: ['git push *', 'jj git push *', 'td close *', 'gh pr merge *'],
      writableRoots: [],
      allowedTdActions: ['*'],
      canPush: false,
      canApproveTasks: false,
      canManageWorkspaces: false,
      requiresHumanApprovalForExternalEffects: true,
    },
    researcher: {
      role: 'researcher',
      allowedCommands: ['rg *', 'find *', 'ls *', 'jj status', 'jj log *', 'td *'],
      deniedCommands: ['git push *', 'jj git push *', 'td close *', 'gh pr merge *'],
      writableRoots: [],
      allowedTdActions: ['*'],
      canPush: false,
      canApproveTasks: false,
      canManageWorkspaces: false,
      requiresHumanApprovalForExternalEffects: true,
    },
  },
  herdr: { command: 'herdr' },
  jj: { workspaceRoot: '../workspaces', integrationBookmark: 'main' },
  td: { command: 'td' },
  workerSelection: {
    executables: { pi: 'pi', codex: 'codex', claude: 'claude', hermes: 'hermes' },
    profiles: {
      'pi-luna-medium': { harness: 'pi', model: 'openai-codex/gpt-5.6-luna', effort: 'medium' },
      'pi-sol-high': { harness: 'pi', model: 'openai-codex/gpt-5.6-sol', effort: 'high' },
      'codex-luna-medium': { harness: 'codex', model: 'gpt-5.6-luna', effort: 'medium' },
      'codex-sol-high': { harness: 'codex', model: 'gpt-5.6-sol', effort: 'high' },
      'claude-sonnet-medium': { harness: 'claude', model: 'sonnet', effort: 'medium' },
      'claude-sonnet-high': { harness: 'claude', model: 'sonnet', effort: 'high' },
      'claude-opus-high': { harness: 'claude', model: 'opus', effort: 'high' },
      'hermes-fast': { harness: 'hermes', effort: 'low' },
    },
    assignments: {
      implementer: {
        low: ['pi-luna-medium', 'codex-luna-medium'],
        medium: ['codex-luna-medium', 'pi-luna-medium'],
        high: ['codex-sol-high', 'pi-sol-high'],
      },
      researcher: {
        low: ['hermes-fast', 'claude-sonnet-medium'],
        medium: ['claude-sonnet-medium', 'pi-luna-medium'],
        high: ['pi-sol-high', 'claude-opus-high'],
      },
      tester: {
        low: ['hermes-fast', 'pi-luna-medium'],
        medium: ['codex-luna-medium', 'pi-luna-medium'],
        high: ['codex-sol-high', 'pi-sol-high'],
      },
      reviewer: {
        low: ['claude-sonnet-medium', 'pi-luna-medium'],
        medium: ['claude-sonnet-high', 'pi-sol-high'],
        high: ['claude-opus-high', 'pi-sol-high'],
      },
    },
    workspace: { defaultMode: 'auto', baseRev: '@' },
  },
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

  if (isObject(overlay.workerSelection)) {
    const selection = overlay.workerSelection;
    if (isObject(selection.executables)) {
      config.workerSelection.executables = { ...config.workerSelection.executables, ...selection.executables };
    }
    if (isObject(selection.profiles)) {
      config.workerSelection.profiles = { ...config.workerSelection.profiles, ...selection.profiles } as typeof config.workerSelection.profiles;
    }
    if (isObject(selection.workspace)) {
      config.workerSelection.workspace = { ...config.workerSelection.workspace, ...selection.workspace };
    }
    if (isObject(selection.assignments)) {
      for (const [role, complexities] of Object.entries(selection.assignments)) {
        if (role === 'overseer' || !roleSet.has(role) || !isObject(complexities)) continue;
        const workerRole = role as Exclude<OverseerRole, 'overseer'>;
        config.workerSelection.assignments[workerRole] = {
          ...config.workerSelection.assignments[workerRole],
          ...complexities,
        } as typeof config.workerSelection.assignments[typeof workerRole];
      }
    }
  }

  if (isObject(overlay.roles)) {
    for (const [roleName, roleOverlay] of Object.entries(overlay.roles)) {
      const role = parseRole(roleName);
      if (!isObject(roleOverlay)) continue;
      config.roles[role] = { ...config.roles[role], ...roleOverlay, role } as RolePolicy;
      validateRolePolicy(config.roles[role]);
    }
  }

  validateWorkerSelection(config);
  return config;
}

function validateWorkerSelection(config: OverseerConfig): void {
  for (const assignments of Object.values(config.workerSelection.assignments)) {
    for (const profiles of Object.values(assignments)) {
      if (profiles.length === 0) throw new Error('Worker assignment must contain at least one profile');
      for (const profile of profiles) {
        if (!config.workerSelection.profiles[profile]) throw new Error(`Unknown worker profile: ${profile}`);
      }
    }
  }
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
