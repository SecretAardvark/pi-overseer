import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { isToolCallEventType } from '@earendil-works/pi-coding-agent';
import { loadConfig } from './config';
import { evaluateCommand } from './command-policy';
import { createPolicyActivation, isPolicyEnabledForEnvironment } from './policy-activation';
import { registerOverseerCommands } from './commands';
import { appendAuditEvent } from './state';
import { refreshOverseerStatus } from './status';
import { registerOverseerTools } from './tools';
import type { OverseerRole } from './types';

export default function piOverseerExtension(pi: ExtensionAPI) {
  const activation = createPolicyActivation(false);
  registerOverseerTools(pi);
  registerOverseerCommands(pi, {
    activatePolicy: activation.enable,
    isPolicyEnabled: activation.isEnabled,
  });

  pi.on('tool_call', async (event, ctx) => {
    if (!isToolCallEventType('bash', event)) return;

    const command = String(event.input.command ?? '');
    const config = await loadConfig(ctx.cwd);
    if (!activation.isEnabled() && !isPolicyEnabledForEnvironment(process.env, config.enabledByDefault)) return;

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
      await refreshOverseerStatus(ctx, role);
      return { block: true, reason: decision.reason };
    }
  });

  pi.on('session_start', async (_event, ctx) => {
    const config = await loadConfig(ctx.cwd);
    if (isPolicyEnabledForEnvironment(process.env, config.enabledByDefault)) activation.enable();
    else activation.disable();
    await refreshOverseerStatus(ctx, currentRoleForSession(config.defaultRole));
  });

  pi.on('tool_execution_end', async (_event, ctx) => {
    const config = await loadConfig(ctx.cwd);
    await refreshOverseerStatus(ctx, currentRoleForSession(config.defaultRole));
  });
}

function currentRoleForSession(defaultRole: OverseerRole): OverseerRole {
  const role = process.env.PI_OVERSEER_ROLE;
  if (role === 'overseer' || role === 'implementer' || role === 'tester' || role === 'reviewer' || role === 'researcher') {
    return role;
  }
  return defaultRole;
}

