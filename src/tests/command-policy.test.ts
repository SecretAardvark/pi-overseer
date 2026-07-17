import { describe, expect, test } from 'bun:test';
import { defaultConfig } from '../config';
import { evaluateCommand } from '../command-policy';

describe('command policy evaluation', () => {
  test('implementer cannot push', () => {
    const decision = evaluateCommand('implementer', 'jj git push --bookmark main', defaultConfig);

    expect(decision.allow).toBe(false);
    if (!decision.allow) expect(decision.reason).toContain('push');
  });

  test('all worker roles can access td usage', () => {
    for (const role of ['implementer', 'tester', 'reviewer', 'researcher'] as const) {
      expect(evaluateCommand(role, 'td usage --new-session', defaultConfig)).toEqual({ allow: true });
    }
  });

  test('reviewer can approve tasks', () => {
    expect(evaluateCommand('reviewer', 'td approve td-123', defaultConfig)).toEqual({ allow: true });
  });

  test('non-overseer roles cannot close tasks', () => {
    const decision = evaluateCommand('implementer', 'td close td-123', defaultConfig);

    expect(decision.allow).toBe(false);
    if (!decision.allow) expect(decision.reason).toContain('close');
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

describe('command policy bypass resistance', () => {
  test('compound command containing push still requires human approval for overseer', () => {
    const decision = evaluateCommand('overseer', 'cd /tmp && jj git push --bookmark main', defaultConfig);
    expect(decision.allow).toBe(false);
    if (!decision.allow) expect(decision.requiresHumanApproval).toBe(true);
  });

  test('compound command containing push is denied for implementer', () => {
    const decision = evaluateCommand('implementer', 'npm test && git push origin main', defaultConfig);
    expect(decision.allow).toBe(false);
    if (!decision.allow) expect(decision.reason).toContain('push');
  });

  test('semicolon and pipe segments are each evaluated for workers', () => {
    expect(evaluateCommand('researcher', 'ls -la; jj git push', defaultConfig).allow).toBe(false);
    expect(evaluateCommand('researcher', 'rg foo | xargs rm', defaultConfig).allow).toBe(false);
  });

  test('uninspectable shell wrappers require human approval for overseer', () => {
    for (const command of ['bash -c "jj git push"', 'sh -c "npm publish"', 'eval "$PAYLOAD"', 'xargs -I{} sh -c "{}"']) {
      const decision = evaluateCommand('overseer', command, defaultConfig);
      expect(decision.allow).toBe(false);
      if (!decision.allow) expect(decision.requiresHumanApproval).toBe(true);
    }
  });

  test('shell wrappers are denied for workers (not in allowlist)', () => {
    expect(evaluateCommand('implementer', 'bash -c "echo hi"', defaultConfig).allow).toBe(false);
  });

  test('workers can still cd within compound allowed commands', () => {
    expect(evaluateCommand('implementer', 'cd packages/core && npm test', defaultConfig)).toEqual({ allow: true });
  });

  test('every segment must be allowlisted for workers', () => {
    expect(evaluateCommand('tester', 'npm test && rm -rf node_modules', defaultConfig).allow).toBe(false);
  });
});
