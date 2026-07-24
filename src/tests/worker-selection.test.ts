import { describe, expect, test } from 'bun:test';
import { defaultConfig } from '../config';
import { resolveWorkerCandidates } from '../worker-selection';

describe('worker selection', () => {
  test('medium implementer prefers Codex Luna at medium effort', () => {
    const result = resolveWorkerCandidates(
      { role: 'implementer', complexity: 'medium' },
      defaultConfig.workerSelection,
    );
    expect(result[0]).toEqual(expect.objectContaining({
      profile: 'codex-luna-medium', harness: 'codex', model: 'gpt-5.6-luna', effort: 'medium', exact: false,
    }));
    expect(result[0].reason).toContain('implementer/medium');
  });

  test('named profile replaces role defaults', () => {
    const [candidate] = resolveWorkerCandidates(
      { role: 'researcher', complexity: 'high', profile: 'hermes-fast' },
      defaultConfig.workerSelection,
    );
    expect(candidate.profile).toBe('hermes-fast');
    expect(candidate.exact).toBe(true);
  });

  test('exact harness override requires a model except for Hermes', () => {
    expect(() => resolveWorkerCandidates(
      { role: 'implementer', complexity: 'medium', harness: 'codex' },
      defaultConfig.workerSelection,
    )).toThrow('model is required');
  });

  test('model-only override patches only the primary configured profile as exact', () => {
    const result = resolveWorkerCandidates(
      { role: 'implementer', complexity: 'medium', model: 'local-luna' },
      defaultConfig.workerSelection,
    );
    expect(result).toEqual([expect.objectContaining({
      profile: 'codex-luna-medium', harness: 'codex', model: 'local-luna', exact: true,
    })]);
  });

  test('effort-only override patches only the primary configured profile as exact', () => {
    const result = resolveWorkerCandidates(
      { role: 'reviewer', complexity: 'high', effort: 'high' },
      defaultConfig.workerSelection,
    );
    expect(result).toEqual([expect.objectContaining({
      profile: 'claude-opus-high', harness: 'claude', effort: 'high', exact: true,
    })]);
  });

  test('exact override produces one non-fallback candidate', () => {
    const result = resolveWorkerCandidates(
      { role: 'reviewer', complexity: 'high', harness: 'claude', model: 'opus', effort: 'xhigh' },
      defaultConfig.workerSelection,
    );
    expect(result).toEqual([expect.objectContaining({ harness: 'claude', model: 'opus', effort: 'xhigh', exact: true })]);
  });
});
