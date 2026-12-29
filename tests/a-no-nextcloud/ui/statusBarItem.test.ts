import { StatusBarItem } from '../../../src/ui/StatusBarItem';
import { SyncSessionSummary } from '../../../src/types';

// The status bar element is Obsidian's `HTMLElement` with its DOM helpers. The node test environment
// has no `document`, so this double records the only two outputs the bar produces: text + tooltip.
class FakeStatusBarEl {
  text = '';
  title = '';
  addClass(): void { /* no-op */ }
  addEventListener(): void { /* no-op */ }
  setText(text: string): void { this.text = text; }
}

function makeBar(): { bar: StatusBarItem; el: FakeStatusBarEl } {
  const el = new FakeStatusBarEl();
  const bar = new StatusBarItem(el as unknown as HTMLElement);
  return { bar, el };
}

function session(overrides: Partial<SyncSessionSummary> = {}): SyncSessionSummary {
  return {
    startedAt: 0, completedAt: 0,
    uploadedCount: 0, downloadedCount: 0, deletedCount: 0, mergedCount: 0,
    conflictedCount: 0, errorCount: 0, retriedFiles: [], errors: [],
    ...overrides,
  };
}

describe('StatusBarItem — explicit sync outcome', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date(2026, 11, 29, 9, 12));
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('does not claim success before any sync has run', () => {
    const { bar, el } = makeBar();
    expect(el.text).toBe('⚪ Nextcloud · never synced');
    expect(el.title).toContain('not synced yet');
  });

  it('shows syncing state and per-file progress', () => {
    const { bar, el } = makeBar();
    bar.setStatus('syncing');
    expect(el.text).toBe('🔄 Syncing…');
    bar.setProgress(12, 150);
    expect(el.text).toBe('🔄 Syncing 12/150');
  });

  it('says "Up to date" explicitly after a clean sync with no changes', () => {
    const { bar, el } = makeBar();
    bar.setStatus('syncing');
    bar.setSyncComplete(0, 0, 0, 0);
    expect(el.text).toBe('✅ Up to date · 09:12');
    expect(el.title).toContain('Last sync completed');
    expect(el.title).toContain('up to date');
  });

  it('says "Synced" explicitly after a clean sync with changes', () => {
    const { bar, el } = makeBar();
    bar.setSyncComplete(2, 1, 0, 0);
    expect(el.text).toBe('✅ Synced · 09:12');
    expect(el.title).toContain('↑ 2 uploaded, ↓ 1 downloaded');
  });

  it('shows error count + time instead of a green success state', () => {
    const { bar, el } = makeBar();
    bar.setSyncComplete(0, 0, 0, 1);
    expect(el.text).toBe('🔴 1 error · 09:12');
    bar.setSyncComplete(0, 0, 0, 2);
    expect(el.text).toBe('🔴 2 errors · 09:12');
  });

  it('shows conflict count + time when a sync completed with conflicts', () => {
    const { bar, el } = makeBar();
    bar.setSyncComplete(0, 0, 2, 0);
    expect(el.text).toBe('🟡 2 conflicts · 09:12');
  });

  it('errors outrank conflicts in the bar text', () => {
    const { bar, el } = makeBar();
    bar.setSyncComplete(0, 0, 2, 1);
    expect(el.text).toBe('🔴 1 error · 09:12');
    expect(el.title).toContain('2 conflicts still open');
  });

  it('restoreSession shows the persisted last outcome (date-prefixed when older than today)', () => {
    const { bar, el } = makeBar();
    const completedAt = new Date(2026, 11, 28, 21, 49).getTime();
    bar.restoreSession(session({ completedAt, errorCount: 1 }), 0);
    expect(el.text).toBe('🔴 1 error · 12-28 21:49');

    bar.restoreSession(session({ completedAt, uploadedCount: 1 }), 0);
    expect(el.text).toBe('✅ Synced · 12-28 21:49');
  });

  it('restoreSession uses the conflict count from state, not only the session summary', () => {
    const { bar, el } = makeBar();
    bar.restoreSession(session({ completedAt: new Date(2026, 11, 28, 21, 49).getTime() }), 1);
    expect(el.text).toBe('🟡 1 conflict · 12-28 21:49');
  });
});
