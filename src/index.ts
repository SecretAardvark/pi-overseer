import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { isToolCallEventType } from '@earendil-works/pi-coding-agent';
import { mkdir, appendFile } from 'node:fs/promises';
import { join } from 'node:path';
import { loadConfig } from './config';
import { evaluateCommand } from './command-policy';
import type { OverseerRole } from './types';

export default function piOverseerExtension(pi: ExtensionAPI) {
  pi.on('tool_call', async (event, ctx) => {
    if (!isToolCallEventType('bash', event)) return;

    const command = String(event.input.command ?? '');
    const config = await loadConfig(ctx.cwd);
    const role = currentRoleForSession(config.defaultRole);
    const decision = evaluateCommand(role, command, config);

    if (!decision.allow) {
      await appendAuditEvent(ctx.cwd, {
        type: 'command_denied',
        role,
        command,
        reason: decision.reason,
        timestamp: new Date().toISOString(),
      });
      return { block: true, reason: decision.reason };
    }
  });

  pi.on('session_start', async (_event, ctx) => {
    const config = await loadConfig(ctx.cwd);
    ctx.ui.setStatus('overseer', `role: ${currentRoleForSession(config.defaultRole)}`);
  });
}

function currentRoleForSession(defaultRole: OverseerRole): OverseerRole {
  const role = process.env.PI_OVERSEER_ROLE;
  if (role === 'overseer' || role === 'implementer' || role === 'tester' || role === 'reviewer' || role === 'researcher') {
    return role;
  }
  return defaultRole;
}

async function appendAuditEvent(projectRoot: string, event: Record<string, unknown>): Promise<void> {
  const dir = join(projectRoot, '.pi', 'overseer');
  await mkdir(dir, { recursive: true });
  await appendFile(join(dir, 'events.jsonl'), `${JSON.stringify(event)}\n`);
}
