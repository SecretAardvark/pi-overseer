import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { createApprovalToken } from './gates';
import { loadAgents, saveAgents, type OverseerAgentRecord } from './state';
import { defaultConfig, loadConfig } from './config';
import type { OverseerRole } from './types';

export interface CommandRegistrationOptions {
  getRole?: () => OverseerRole;
  getRevision?: (cwd: string) => Promise<string>;
  activatePolicy?: () => void;
  isPolicyEnabled?: () => boolean;
}

export function registerOverseerCommands(pi: ExtensionAPI, options: CommandRegistrationOptions = {}): void {
  const getRole = options.getRole ?? getCurrentRole;
  const getRevision = options.getRevision ?? (async () => 'unknown');
  const activatePolicy = options.activatePolicy ?? (() => {});
  const isPolicyEnabled = options.isPolicyEnabled ?? (() => false);

  pi.registerCommand('overseer', {
    description: 'Show overseer dashboard',
    handler: async (_args, ctx) => {
      activatePolicy();
      const role = getRole();
      const agents = await loadAgents(ctx.cwd);
      const lines = [`policy: ${isPolicyEnabled() ? 'active' : 'inactive'}`, `role: ${role}`, 'active agents:'];
      for (const agent of agents) lines.push(`${agent.agentId} ${agent.role} ${agent.taskId ?? '-'} ${agent.workspacePath} ${agent.status}`);
      ctx.ui.notify(lines.join('\n'), 'info');
    },
  });

  pi.registerCommand('overseer-spawn', {
    description: 'Record/spawn a role worker: /overseer-spawn implementer td-123',
    handler: async (args, ctx) => {
      if (getRole() !== 'overseer') {
        ctx.ui.notify('denied: only overseer can spawn agents', 'warning');
        return;
      }
      const [role, taskId] = args.trim().split(/\s+/) as [OverseerRole, string];
      if (!isRole(role) || !taskId) {
        ctx.ui.notify('Usage: /overseer-spawn <role> <taskId>', 'warning');
        return;
      }
      const now = new Date().toISOString();
      const config = await loadConfig(ctx.cwd).catch(() => defaultConfig);
      const agent: OverseerAgentRecord = {
        agentId: `${role}-${taskId}`,
        role,
        taskId,
        workspacePath: `${config.jj.workspaceRoot}/${taskId}-${role}`,
        status: 'starting',
        createdAt: now,
        updatedAt: now,
      };
      const agents = (await loadAgents(ctx.cwd)).filter((existing) => existing.agentId !== agent.agentId);
      agents.push(agent);
      await saveAgents(ctx.cwd, agents);
      ctx.ui.notify(`recorded spawn request for ${agent.agentId}`, 'info');
    },
  });

  pi.registerCommand('overseer-handoffs', {
    description: 'List handoffs by task and agent',
    handler: async (_args, ctx) => {
      ctx.ui.notify(`Handoffs live under ${ctx.cwd}/.pi/overseer/handoffs`, 'info');
    },
  });

  pi.registerCommand('overseer-policy', {
    description: 'Show effective overseer policy for current role',
    handler: async (_args, ctx) => {
      const config = await loadConfig(ctx.cwd).catch(() => defaultConfig);
      const role = getRole();
      ctx.ui.notify(JSON.stringify(config.roles[role], null, 2), 'info');
    },
  });

  pi.registerCommand('overseer-approve-external', {
    description: 'Approve an exact external side-effect command',
    handler: async (args, ctx) => {
      if (getRole() !== 'overseer') {
        ctx.ui.notify('denied: only overseer can approve external actions', 'warning');
        return;
      }
      const command = args.trim();
      if (!command) {
        ctx.ui.notify('Usage: /overseer-approve-external <command>', 'warning');
        return;
      }
      const revision = await getRevision(ctx.cwd);
      const prompt = [
        'Approve external action?',
        '',
        'Command:',
        command,
        '',
        'Current revision:',
        revision,
        '',
        'Risk:',
        'Creates, mutates, or deletes external/remote state.',
        '',
        'Proceed?',
      ].join('\n');
      const ok = await ctx.ui.confirm('Approve external action?', prompt);
      if (!ok) {
        ctx.ui.notify('approval cancelled', 'info');
        return;
      }
      const token = await createApprovalToken(ctx.cwd, { role: 'overseer', command, revision, ttlMs: 5 * 60_000 });
      ctx.ui.notify(`approval token: ${token}`, 'info');
    },
  });
}

function getCurrentRole(): OverseerRole {
  const role = process.env.PI_OVERSEER_ROLE;
  return isRole(role) ? role : defaultConfig.defaultRole;
}

function isRole(value: unknown): value is OverseerRole {
  return value === 'overseer' || value === 'implementer' || value === 'tester' || value === 'reviewer' || value === 'researcher';
}
