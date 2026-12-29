// Pure text for the sync-status surfaces (desktop status bar + Sync Status dialog). Kept free of
// Obsidian imports so the wording that answers "did my sync finish?" is unit-testable without a DOM.

import { SyncSessionSummary } from '../types';
import { formatClock24 } from './timeFormat';

/** "1 error" / "2 errors" — simple English pluralization. */
export function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? '' : 's'}`;
}

/** True when the session transferred or merged anything (as opposed to failing before doing work). */
function didSyncWork(s: SyncSessionSummary): boolean {
  return s.uploadedCount + s.downloadedCount + s.deletedCount + s.mergedCount > 0;
}

export interface SessionVerdict {
  icon: '✅' | '⚠️' | '❌';
  /** Short plain-English outcome for session-history rows. */
  label: string;
}

/**
 * Classify a finished session from its counts only (nothing extra is persisted):
 *   - errors and no work done → failed
 *   - errors and some work    → finished with errors (partial)
 *   - conflicts               → completed with conflicts
 *   - otherwise               → completed
 */
export function sessionVerdict(s: SyncSessionSummary): SessionVerdict {
  if (s.errorCount > 0) {
    return didSyncWork(s)
      ? { icon: '⚠️', label: 'Finished with errors' }
      : { icon: '❌', label: 'Failed' };
  }
  if (s.conflictedCount > 0) return { icon: '⚠️', label: 'Completed with conflicts' };
  return { icon: '✅', label: 'Completed' };
}

/**
 * Unambiguous one-line outcome for the Sync Status dialog banner. Says explicitly whether the last
 * sync completed or failed, instead of leaving the user to interpret a row of counters.
 */
export function formatSessionHeadline(s: SyncSessionSummary): string {
  if (s.errorCount > 0) {
    const errors = plural(s.errorCount, 'error');
    return didSyncWork(s)
      ? `⚠️ Last sync finished with ${errors}`
      : `❌ Last sync failed — ${errors}`;
  }
  if (s.conflictedCount > 0) {
    return `⚠️ Last sync completed with ${plural(s.conflictedCount, 'conflict')}`;
  }
  if (didSyncWork(s)) {
    const parts: string[] = [];
    if (s.uploadedCount > 0) parts.push(`↑ ${s.uploadedCount}`);
    if (s.downloadedCount > 0) parts.push(`↓ ${s.downloadedCount}`);
    if (s.deletedCount > 0) parts.push(`🗑 ${s.deletedCount}`);
    if (s.mergedCount > 0) parts.push(`⟷ ${s.mergedCount}`);
    return `✅ Last sync completed — ${parts.join('  ')}`;
  }
  return '✅ Last sync completed — Up to date';
}

/** Detailed timestamp + counters line shown under the dialog banner. */
export function formatSessionCounts(s: SyncSessionSummary, now: number): string {
  const when = formatClock24(s.completedAt ?? s.startedAt, now);
  return `Last sync: ${when}  ·  ↑ ${s.uploadedCount}  ↓ ${s.downloadedCount}  `
    + `⟷ ${s.mergedCount}  ⚠️ ${s.conflictedCount}  ✗ ${s.errorCount}`;
}
