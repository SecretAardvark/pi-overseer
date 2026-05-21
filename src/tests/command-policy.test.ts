import { describe, expect, test } from 'bun:test';
import { defaultConfig } from '../config';
import { evaluateCommand } from '../command-policy';

describe('command policy evaluation', () => {
  test('implementer cannot push', () => {
    const decision = evaluateCommand('implementer', 'jj git push --bookmark main', defaultConfig);

    expect(decision.allow).toBe(false);
    if (!decision.allow) expect(decision.reason).toContain('push');
  });

  test('implementer cannot approve tasks', () => {
    const decision = evaluateCommand('implementer', 'td approve td-123', defaultConfig);

    expect(decision.allow).toBe(false);
    if (!decision.allow) expect(decision.reason).toContain('approve');
  });

  test('tester cannot write outside writable roots', () => {
    const decision = evaluateCommand('tester', 'echo ok > src/file.ts', defaultConfig);

    expect(decision.allow).toBe(false);
    if (!decision.allow) expect(decision.reason).toContain('writable root');
  });

  test('overseer external side effects require human approval', () => {
    const decision = evaluateCommand('overseer', 'jj git push --bookmark main', defaultConfig);

    expect(decision.allow).toBe(false);
    if (!decision.allow) {
      expect(decision.requiresHumanApproval).toBe(true);
      expect(decision.reason).toContain('human approval');
    }
  });

  test('normalizes whitespace and allows matching commands', () => {
    expect(evaluateCommand('implementer', '  npm   test   -- src/tests/policy.test.ts  ', defaultConfig)).toEqual({ allow: true });
  });

  test('non-overseer commands are denied when not explicitly allowed', () => {
    const decision = evaluateCommand('reviewer', 'npm test', defaultConfig);

    expect(decision.allow).toBe(false);
    if (!decision.allow) expect(decision.reason).toContain('not allowed');
  });
});
