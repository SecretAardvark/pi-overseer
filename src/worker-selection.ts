import type {
  OverseerRole,
  WorkerComplexity,
  WorkerEffort,
  WorkerHarness,
  WorkerProfile,
  WorkerSelectionConfig,
} from './types';

export interface WorkerSelectionRequest {
  role: Exclude<OverseerRole, 'overseer'>;
  complexity: WorkerComplexity;
  profile?: string;
  harness?: WorkerHarness;
  model?: string;
  effort?: WorkerEffort;
}

export interface ResolvedWorkerCandidate extends WorkerProfile {
  profile: string;
  exact: boolean;
  reason: string;
}

export function resolveWorkerCandidates(
  request: WorkerSelectionRequest,
  config: WorkerSelectionConfig,
): ResolvedWorkerCandidate[] {
  if (request.harness) {
    if (request.harness !== 'hermes' && !request.model) {
      throw new Error(`model is required for exact ${request.harness} override`);
    }
    return [{
      profile: 'exact-override',
      harness: request.harness,
      model: request.model,
      effort: request.effort ?? 'medium',
      exact: true,
      reason: `exact override for ${request.role}/${request.complexity}`,
    }];
  }

  const configured = config.assignments[request.role][request.complexity];
  const names = request.profile
    ? [request.profile]
    : request.model || request.effort
      ? [configured[0]]
      : configured;
  return names.map((profile) => {
    const value = config.profiles[profile];
    if (!value) throw new Error(`Unknown worker profile: ${profile}`);
    return {
      ...value,
      model: request.model ?? value.model,
      effort: request.effort ?? value.effort,
      profile,
      exact: Boolean(request.profile || request.model || request.effort),
      reason: request.profile
        ? `explicit profile ${profile}`
        : request.model
          ? `model override of primary profile ${profile}`
          : request.effort
            ? `effort override of primary profile ${profile}`
            : `configured candidate for ${request.role}/${request.complexity}`,
    };
  });
}
