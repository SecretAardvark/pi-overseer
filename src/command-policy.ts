import { defaultConfig } from './config';
import type { CommandDecision, OverseerConfig, OverseerRole } from './types';

const externalSideEffectPatterns = [
  'jj git push *',
  'git push *',
  'gh pr merge *',
  'gh repo delete *',
  'gh secret set *',
  'gh variable set *',
  'npm publish *',
  'pnpm publish *',
  'bun publish *',
];

export async function handleBashCommandPolicy(args: {
  projectRoot: string;
  role: OverseerRole;
  command: string;
  config?: OverseerConfig;
}): Promise<CommandDecision> {
  return evaluateCommand(args.role, args.command, args.config ?? defaultConfig);
}

export function evaluateCommand(
  role: OverseerRole,
  command: string,
  config: OverseerConfig = defaultConfig,
): CommandDecision {
  const normalized = normalizeCommand(command);
  const policy = config.roles[role];

  if (policy.requiresHumanApprovalForExternalEffects && matchesAny(externalSideEffectPatterns, normalized)) {
    if (role === 'overseer' && policy.canPush) {
      return {
        allow: false,
        reason: 'external side-effect command requires human approval',
        requiresHumanApproval: true,
      };
    }
  }

  const deniedPattern = policy.deniedCommands.find((pattern) => matchesPattern(pattern, normalized));
  if (deniedPattern) {
    return { allow: false, reason: deniedReason(deniedPattern) };
  }

  if (policy.writableRoots.length === 0 && looksLikeFileWrite(normalized)) {
    return { allow: false, reason: 'command writes files but role has no writable root' };
  }

  if (matchesAny(policy.allowedCommands, normalized)) return { allow: true };

  return { allow: false, reason: `command is not allowed for role ${role}` };
}

export function normalizeCommand(command: string): string {
  return command.trim().replace(/\s+/g, ' ');
}

function matchesAny(patterns: string[], command: string): boolean {
  return patterns.some((pattern) => matchesPattern(pattern, command));
}

function matchesPattern(pattern: string, command: string): boolean {
  const normalizedPattern = normalizeCommand(pattern);
  if (normalizedPattern === '*') return true;
  if (!normalizedPattern.endsWith('*')) return command === normalizedPattern;

  const prefix = normalizedPattern.slice(0, -1);
  return command.startsWith(prefix);
}

function looksLikeFileWrite(command: string): boolean {
  return /(^|\s)(>|>>|2>|&>|tee\s+)\s*\S+/.test(command);
}

function deniedReason(pattern: string): string {
  if (pattern.includes('push')) return 'push commands are denied for this role';
  if (pattern.includes('approve')) return 'task approve commands are denied for this role';
  if (pattern.includes('close')) return 'task close commands are denied for this role';
  return `command denied by policy: ${pattern}`;
}
