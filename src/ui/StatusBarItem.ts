import { SyncSessionSummary, SyncStatus } from '../types';
import { plural } from './statusPresentation';
import { formatClock24 } from './timeFormat';

/** Status-bar surface used by the sync engine. Implemented by StatusBarItem and NullStatusBar. */
export interface IStatusBar {
  setStatus(status: SyncStatus): void;
  setProgress(processed: number, total: number): void;
  setConflictCount(count: number): void;
  setErrorCount(count: number): void;
  setSyncComplete(uploadedCount: number, downloadedCount: number, conflictCount: number, errorCount: number): void;
}

export class StatusBarItem implements IStatusBar {
  private conflictCount = 0;
  private errorCount = 0;
  private status: SyncStatus = 'idle';
  private lastSyncTime: number | null = null;
  private progressText = '';
  private uploadedCount = 0;
  private downloadedCount = 0;
  /** True once a session has finished (successfully or not) in this session or was restored. */
  private hasCompleted = false;

  constructor(private readonly el: HTMLElement, onClick?: () => void) {
    if (onClick) {
      this.el.addClass('mod-clickable'); // built-in status-bar clickable styling (cursor/hover)
      this.el.addEventListener('click', onClick);
    }
    this.render();
  }

  setStatus(status: SyncStatus): void {
    this.status = status;
    if (status !== 'syncing') this.progressText = '';
    this.render();
  }

  /** Show per-file progress during sync: "🔄 12/150" */
  setProgress(processed: number, total: number): void {
    this.status = 'syncing';
    this.progressText = `${processed}/${total}`;
    this.render();
  }

  setConflictCount(count: number): void {
    this.conflictCount = count;
    this.status = count > 0 ? 'conflict' : (this.errorCount > 0 ? 'error' : 'idle');
    this.render();
  }

  setErrorCount(count: number): void {
    this.errorCount = count;
    this.render();
  }

  setSyncComplete(
    uploadedCount: number, downloadedCount: number,
    conflictCount: number, errorCount: number,
    completedAt: number = Date.now(),
  ): void {
    this.lastSyncTime = completedAt;
    this.uploadedCount = uploadedCount;
    this.downloadedCount = downloadedCount;
    this.conflictCount = conflictCount;
    this.errorCount = errorCount;
    this.hasCompleted = true;
    this.progressText = '';
    // Errors outrank conflicts: a run that could not finish is the more urgent signal.
    this.status = errorCount > 0 ? 'error' : (conflictCount > 0 ? 'conflict' : 'idle');
    this.render();
  }

  /**
   * Seed the bar from the newest persisted session right after startup, so it shows the last known
   * result (and its time) instead of resetting to "never synced" every time Obsidian restarts.
   */
  restoreSession(summary: SyncSessionSummary, conflictCount: number): void {
    this.setSyncComplete(
      summary.uploadedCount, summary.downloadedCount,
      conflictCount, summary.errorCount,
      summary.completedAt ?? summary.startedAt,
    );
  }

  private render(): void {
    let text: string;
    if (this.status === 'syncing') {
      text = this.progressText ? `🔄 Syncing ${this.progressText}` : '🔄 Syncing…';
    } else if (this.errorCount > 0) {
      text = `🔴 ${plural(this.errorCount, 'error')}${this.whenSuffix()}`;
    } else if (this.conflictCount > 0) {
      text = `🟡 ${plural(this.conflictCount, 'conflict')}${this.whenSuffix()}`;
    } else if (this.hasCompleted) {
      const changed = this.uploadedCount + this.downloadedCount > 0;
      text = `✅ ${changed ? 'Synced' : 'Up to date'}${this.whenSuffix()}`;
    } else {
      text = '⚪ Nextcloud · never synced';
    }

    this.el.setText(text);
    this.el.title = this.getTooltip();
  }

  /** ` · HH:mm` (or ` · MM-DD HH:mm` from another day) when a completed attempt has a timestamp. */
  private whenSuffix(): string {
    if (this.lastSyncTime === null) return '';
    return ` · ${formatClock24(this.lastSyncTime, Date.now())}`;
  }

  private getTooltip(): string {
    if (this.status === 'syncing') {
      return this.progressText
        ? `Syncing with Nextcloud… ${this.progressText}`
        : 'Syncing with Nextcloud…';
    }
    if (!this.hasCompleted) return 'Nextcloud Sync — not synced yet. Click for details.';
    const when = new Date(this.lastSyncTime ?? 0).toLocaleString();
    if (this.errorCount > 0) {
      const conflicts = this.conflictCount > 0
        ? ` ${plural(this.conflictCount, 'conflict')} still open.`
        : '';
      return `Last sync at ${when} finished with ${plural(this.errorCount, 'error')}.${conflicts} Click for details.`;
    }
    if (this.conflictCount > 0) {
      return `Last sync at ${when} completed with ${plural(this.conflictCount, 'conflict')}. Click for details.`;
    }
    const changes = this.uploadedCount + this.downloadedCount > 0
      ? ` — ↑ ${this.uploadedCount} uploaded, ↓ ${this.downloadedCount} downloaded`
      : ' — up to date';
    return `Last sync completed: ${when}${changes}. Click for details.`;
  }
}
