import { expect, test } from 'bun:test';
import { decideWorkspace, nextWorkspaceName } from '../workspace-policy';

const base = { role: 'implementer' as const, mode: 'auto' as const, mayEdit: true, dirty: false, activeMutatingOwner: false, independent: false };

test('clean sequential implementer shares', () => {
  expect(decideWorkspace(base)).toEqual({ isolated: false, reason: 'clean sequential implementer' });
});

test('parallel implementer isolates', () => {
  expect(decideWorkspace({ ...base, activeMutatingOwner: true })).toEqual({ isolated: true, reason: 'target owned by active mutating worker' });
});

test('dirty target isolates implementer', () => {
  expect(decideWorkspace({ ...base, dirty: true }).isolated).toBe(true);
});

test('reviewer shares read-only even when target is dirty', () => {
  expect(decideWorkspace({ ...base, role: 'reviewer', mayEdit: false, dirty: true }).isolated).toBe(false);
});

test('editing tester always isolates', () => {
  expect(decideWorkspace({ ...base, role: 'tester', mayEdit: true }).isolated).toBe(true);
});

test('reviewers and researchers cannot request edit access', () => {
  expect(() => decideWorkspace({ ...base, role: 'reviewer', mayEdit: true })).toThrow('reviewer cannot edit');
  expect(() => decideWorkspace({ ...base, role: 'researcher', mayEdit: true })).toThrow('researcher cannot edit');
});

test('explicit shared mode rejects incompatible mutating workers', () => {
  expect(() => decideWorkspace({ ...base, role: 'tester', mode: 'shared' })).toThrow('editing tester requires isolation');
  expect(() => decideWorkspace({ ...base, mode: 'shared', activeMutatingOwner: true })).toThrow('active mutating worker');
});

test('explicit modes win', () => {
  expect(decideWorkspace({ ...base, mode: 'isolated' }).isolated).toBe(true);
  expect(decideWorkspace({ ...base, mode: 'shared', dirty: true }).isolated).toBe(false);
});

test('workspace names avoid collisions', () => {
  expect(nextWorkspaceName('td-123', 'implementer', ['td-123-implementer', 'td-123-implementer-2'])).toBe('td-123-implementer-3');
});
