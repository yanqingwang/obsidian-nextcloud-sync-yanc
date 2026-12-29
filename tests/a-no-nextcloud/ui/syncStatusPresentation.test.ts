import {
  formatSessionCounts,
  formatSessionHeadline,
  plural,
  sessionVerdict,
} from '../../../src/ui/statusPresentation';
import { formatDuration } from '../../../src/ui/timeFormat';
import { SyncSessionSummary } from '../../../src/types';

function session(overrides: Partial<SyncSessionSummary> = {}): SyncSessionSummary {
  return {
    startedAt: 0, completedAt: 0,
    uploadedCount: 0, downloadedCount: 0, deletedCount: 0, mergedCount: 0,
    conflictedCount: 0, errorCount: 0, retriedFiles: [], errors: [],
    ...overrides,
  };
}

describe('formatDuration', () => {
  it('renders seconds under a minute', () => {
    expect(formatDuration(0)).toBe('0s');
    expect(formatDuration(12_000)).toBe('12s');
    expect(formatDuration(45_400)).toBe('45s');
  });

  it('renders minutes + zero-padded seconds', () => {
    expect(formatDuration(186_000)).toBe('3m 06s');
    expect(formatDuration(2_945_000)).toBe('49m 05s');
    expect(formatDuration(120_000)).toBe('2m 00s');
  });

  it('never returns a negative duration', () => {
    expect(formatDuration(-5_000)).toBe('0s');
  });
});

describe('plural', () => {
  it('uses singular for 1 and plural otherwise', () => {
    expect(plural(1, 'error')).toBe('1 error');
    expect(plural(2, 'error')).toBe('2 errors');
    expect(plural(0, 'conflict')).toBe('0 conflicts');
  });
});

describe('sessionVerdict', () => {
  it('classifies a clean session as Completed', () => {
    expect(sessionVerdict(session({ uploadedCount: 2 }))).toEqual({ icon: '✅', label: 'Completed' });
  });

  it('classifies conflicts as Completed with conflicts', () => {
    expect(sessionVerdict(session({ conflictedCount: 1 }))).toEqual({ icon: '⚠️', label: 'Completed with conflicts' });
  });

  it('classifies a session that failed before doing work as Failed', () => {
    expect(sessionVerdict(session({ errorCount: 1 }))).toEqual({ icon: '❌', label: 'Failed' });
  });

  it('classifies a session with errors after some work as Finished with errors', () => {
    expect(sessionVerdict(session({ errorCount: 1, downloadedCount: 1 })))
      .toEqual({ icon: '⚠️', label: 'Finished with errors' });
  });
});

describe('formatSessionHeadline', () => {
  it('states Up to date explicitly for a clean no-change session', () => {
    expect(formatSessionHeadline(session())).toBe('✅ Last sync completed — Up to date');
  });

  it('lists what a clean session transferred', () => {
    expect(formatSessionHeadline(session({
      uploadedCount: 2, downloadedCount: 1, deletedCount: 3, mergedCount: 1,
    }))).toBe('✅ Last sync completed — ↑ 2  ↓ 1  🗑 3  ⟷ 1');
  });

  it('reports conflicts clearly', () => {
    expect(formatSessionHeadline(session({ conflictedCount: 2, uploadedCount: 1 })))
      .toBe('⚠️ Last sync completed with 2 conflicts');
  });

  it('says failed for a session with errors and no work', () => {
    expect(formatSessionHeadline(session({ errorCount: 1 })))
      .toBe('❌ Last sync failed — 1 error');
  });

  it('distinguishes partial failure from a total failure', () => {
    expect(formatSessionHeadline(session({ errorCount: 2, uploadedCount: 1 })))
      .toBe('⚠️ Last sync finished with 2 errors');
  });
});

describe('formatSessionCounts', () => {
  it('uses the completion time and shows every counter', () => {
    const now = new Date(2026, 11, 29, 9, 12).getTime();
    const completedAt = new Date(2026, 11, 28, 21, 49).getTime();
    const text = formatSessionCounts(session({
      startedAt: completedAt - 1000, completedAt,
      uploadedCount: 1, downloadedCount: 2, mergedCount: 3, conflictedCount: 4, errorCount: 5,
    }), now);
    expect(text).toBe('Last sync: 12-28 21:49  ·  ↑ 1  ↓ 2  ⟷ 3  ⚠️ 4  ✗ 5');
  });
});
