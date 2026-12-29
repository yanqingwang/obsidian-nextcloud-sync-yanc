import { Notice } from 'obsidian';
import { SyncEngine } from '../../../src/sync/SyncEngine';
import { DEFAULT_SETTINGS, SyncSessionSummary } from '../../../src/types';

// The Node test environment has no `navigator`; syncManual reads navigator.connection only when
// syncOnWifiOnly is on, but guard the global so the module never ReferenceErrors on older runtimes.
(globalThis as { navigator?: unknown }).navigator ??= {};

const NoticeMock = Notice as unknown as { instances: Array<{ message: string }> };

function session(overrides: Partial<SyncSessionSummary> = {}): SyncSessionSummary {
  return {
    startedAt: 0, completedAt: 1,
    uploadedCount: 0, downloadedCount: 0, deletedCount: 0, mergedCount: 0,
    conflictedCount: 0, errorCount: 0, retriedFiles: [], errors: [],
    ...overrides,
  };
}

interface EngineInternals {
  running: boolean;
  syncProgress: { processed: number; total: number };
  lastSummary: SyncSessionSummary | null;
}

function makeEngine(overrides: Record<string, unknown> = {}): SyncEngine {
  const opts = {
    app: {},
    settings: { ...DEFAULT_SETTINGS, syncOnWifiOnly: false },
    localAdapter: {},
    stateDB: {
      setLastSyncTime: jest.fn(),
      save: jest.fn(async () => undefined),
      countConflicted: jest.fn(() => 0),
      getSyncToken: jest.fn(() => null),
      getAllFiles: jest.fn(() => []),
    },
    statusBar: {
      setStatus: jest.fn(),
      setProgress: jest.fn(),
      setConflictCount: jest.fn(),
      setErrorCount: jest.fn(),
      setSyncComplete: jest.fn(),
    },
    webdavFactory: {},
    pluginDir: '',
    configDir: '.obsidian',
    ...overrides,
  };
  return new SyncEngine(opts as never);
}

describe('manual sync feedback (balking)', () => {
  beforeEach(() => {
    NoticeMock.instances = [];
  });

  it('tells the user when a MANUAL click arrives while a sync is already running', async () => {
    const engine = makeEngine();
    (engine as unknown as EngineInternals).running = true;

    await engine.syncManual({ manual: true });

    expect(NoticeMock.instances).toHaveLength(1);
    expect(NoticeMock.instances[0].message).toBe('⏳ A sync is already in progress.');
  });

  it('includes live progress in the already-running notice when known', async () => {
    const engine = makeEngine();
    const internals = engine as unknown as EngineInternals;
    internals.running = true;
    internals.syncProgress = { processed: 12, total: 150 };

    await engine.syncManual({ manual: true });

    expect(NoticeMock.instances[0].message).toBe('⏳ A sync is already in progress (12/150).');
  });

  it('does NOT pop a notice for automatic (non-manual) calls that balk', async () => {
    const engine = makeEngine();
    (engine as unknown as EngineInternals).running = true;

    await engine.syncManual();

    expect(NoticeMock.instances).toHaveLength(0);
  });
});

describe('manual sync feedback (early status)', () => {
  beforeEach(() => {
    NoticeMock.instances = [];
  });

  it('switches the status bar to "syncing" BEFORE connecting, so a slow connect is visible', async () => {
    const order: string[] = [];
    const statusBar = {
      setStatus: jest.fn((s: string) => { order.push(`status:${s}`); }),
      setProgress: jest.fn(),
      setConflictCount: jest.fn(),
      setErrorCount: jest.fn(),
      setSyncComplete: jest.fn(),
    };
    const createClient = jest.fn(async () => {
      order.push('createClient');
      throw new Error('Network request timed out after 30s: PROPFIND');
    });
    const engine = makeEngine({ statusBar, webdavFactory: { createClient } });

    await engine.syncManual({ manual: true });

    expect(order.indexOf('status:syncing')).toBeGreaterThanOrEqual(0);
    expect(order.indexOf('status:syncing')).toBeLessThan(order.indexOf('createClient'));
    // The failed connect still closes out the run with the error count (not a stale "idle").
    expect(statusBar.setSyncComplete).toHaveBeenCalledWith(0, 0, 0, 1);
  });
});

describe('getStatusReport', () => {
  it('exposes live running state and progress for the dialog', () => {
    const engine = makeEngine();
    const internals = engine as unknown as EngineInternals;
    internals.running = true;
    internals.syncProgress = { processed: 3, total: 10 };

    const report = engine.getStatusReport();

    expect(report.running).toBe(true);
    expect(report.progress).toEqual({ processed: 3, total: 10 });
  });

  it('falls back to the newest persisted session after a restart (lastSummary is null)', () => {
    const persisted = session({ startedAt: 100, completedAt: 200, errorCount: 1 });
    const engine = makeEngine({
      sessionHistoryStore: { getRecent: () => [persisted] },
    });

    expect(engine.getStatusReport().summary).toBe(persisted);
  });

  it('prefers the in-session summary over persisted history when both exist', () => {
    const persisted = session({ startedAt: 100, completedAt: 200 });
    const current = session({ startedAt: 300, completedAt: 400 });
    const engine = makeEngine({
      sessionHistoryStore: { getRecent: () => [current, persisted] },
    });
    (engine as unknown as EngineInternals).lastSummary = current;

    expect(engine.getStatusReport().summary).toBe(current);
  });
});
