import type { OverseerRole, WorkerHarness, WorkerSelectionConfig } from './types';
import type { ResolvedWorkerCandidate } from './worker-selection';

export interface HarnessCommandContext {
  role: Exclude<OverseerRole, 'overseer'>;
  taskId?: string;
  cwd: string;
  prompt: string;
  rolePrompt: string;
  mayEdit: boolean;
}

export interface HarnessCommand {
  harness: WorkerHarness;
  executable: string;
  args: string[];
}

export function buildHarnessCommand(
  candidate: ResolvedWorkerCandidate,
  context: HarnessCommandContext,
  config: WorkerSelectionConfig,
): HarnessCommand {
  const executable = config.executables[candidate.harness];
  const combined = `${context.rolePrompt}\n\nRequested effort: ${candidate.effort}\n\nTask:\n${context.prompt}`;
  switch (candidate.harness) {
    case 'pi':
      return { harness: 'pi', executable: 'env', args: [
        `PI_OVERSEER_ROLE=${context.role}`, 'PI_OVERSEER_ENABLED=1', executable,
        ...(candidate.model ? ['--model', candidate.model] : []),
        '--thinking', candidate.effort, '--append-system-prompt', context.rolePrompt, context.prompt,
      ] };
    case 'codex':
      if (!candidate.model) throw new Error('Codex candidate requires model');
      return { harness: 'codex', executable, args: [
        '--model', candidate.model, '-c', `model_reasoning_effort="${candidate.effort}"`,
        '--sandbox', context.mayEdit ? 'workspace-write' : 'read-only', combined,
      ] };
    case 'claude':
      if (!candidate.model) throw new Error('Claude candidate requires model');
      if (candidate.effort === 'off' || candidate.effort === 'minimal') {
        throw new Error(`Claude does not support effort ${candidate.effort}`);
      }
      return { harness: 'claude', executable, args: [
        '--model', candidate.model, '--effort', candidate.effort,
        '--permission-mode', context.mayEdit ? 'acceptEdits' : 'plan', combined,
      ] };
    case 'hermes':
      return { harness: 'hermes', executable, args: [
        'chat', '--query', combined,
        ...(candidate.model ? ['--model', candidate.model] : []),
        ...(candidate.provider ? ['--provider', candidate.provider] : []),
        ...(context.mayEdit ? ['--checkpoints'] : []),
      ] };
  }
}
