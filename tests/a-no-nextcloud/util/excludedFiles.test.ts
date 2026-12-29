// Excluded-file filter (YANC fork).
//
// The predicate is consulted by isSystemExcluded, which is ALSO the remote-deletion scope guard, so
// these cases pin two things at once: what gets skipped, and what a user's entry must NOT capture.
// Exact path only — a folder exclusion is a prefix match, a file exclusion is not.
import {
  normalizeExcludedFile,
  isExcludedFile,
} from '../../../src/util/excludedFiles';

describe('normalizeExcludedFile', () => {
  it('accepts the forms users actually type', () => {
    expect(normalizeExcludedFile('AGENTS.md')).toBe('AGENTS.md');
    expect(normalizeExcludedFile('notes/scratch.md')).toBe('notes/scratch.md');
    expect(normalizeExcludedFile('  notes/scratch.md  ')).toBe('notes/scratch.md');
    expect(normalizeExcludedFile('/notes/scratch.md')).toBe('notes/scratch.md');
    expect(normalizeExcludedFile('./AGENTS.md')).toBe('AGENTS.md');
    expect(normalizeExcludedFile('notes\\scratch.md')).toBe('notes/scratch.md');
    expect(normalizeExcludedFile('notes//scratch.md')).toBe('notes/scratch.md');
  });

  it('rejects anything that cannot name a file', () => {
    expect(normalizeExcludedFile('')).toBeNull();
    expect(normalizeExcludedFile('   ')).toBeNull();
    expect(normalizeExcludedFile('/')).toBeNull();
    expect(normalizeExcludedFile('.')).toBeNull();
    expect(normalizeExcludedFile('notes/*')).toBeNull();
    expect(normalizeExcludedFile('*.md')).toBeNull();
    expect(normalizeExcludedFile('a?b.md')).toBeNull();
    expect(normalizeExcludedFile('../AGENTS.md')).toBeNull();
    expect(normalizeExcludedFile('notes/../AGENTS.md')).toBeNull();
  });
});

describe('isExcludedFile', () => {
  it('matches an exact vault-relative path', () => {
    expect(isExcludedFile('AGENTS.md', ['AGENTS.md'])).toBe(true);
    expect(isExcludedFile('notes/scratch.md', ['notes/scratch.md'])).toBe(true);
  });

  it('does not treat an entry as a folder prefix', () => {
    // This is the whole point of the separate list: excluding a FILE must not exclude a subtree.
    expect(isExcludedFile('notes/scratch.md.bak', ['notes/scratch.md'])).toBe(false);
    expect(isExcludedFile('AGENTS.md/x.md', ['AGENTS.md'])).toBe(false);
    // And a folder entry must not exclude a same-named file elsewhere.
    expect(isExcludedFile('other/AGENTS.md', ['AGENTS.md'])).toBe(false);
  });

  it('is case-sensitive, matching Obsidian logical paths', () => {
    expect(isExcludedFile('agents.md', ['AGENTS.md'])).toBe(false);
  });

  it('tolerates an empty or missing list', () => {
    expect(isExcludedFile('AGENTS.md', [])).toBe(false);
    expect(isExcludedFile('AGENTS.md', undefined)).toBe(false);
    expect(isExcludedFile('AGENTS.md', [''])).toBe(false);
  });

  it('normalizes hand-edited entries on the fly', () => {
    expect(isExcludedFile('AGENTS.md', ['/AGENTS.md'])).toBe(true);
    expect(isExcludedFile('notes/scratch.md', ['notes//scratch.md'])).toBe(true);
  });
});
