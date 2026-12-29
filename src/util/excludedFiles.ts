// Pure helpers for the user-managed "Excluded files" sync filter (YANC fork).
//
// The user lists vault-relative FILE paths — `AGENTS.md`, `notes/scratch.md` — and those files are
// never synced: not uploaded, not downloaded, and (because the same predicate guards server-driven
// deletions) never deleted locally on the server's say-so. Existing copies on either side are left
// in place, exactly like the extension filter: excluding a path means "stop syncing it", not
// "delete it".
//
// Why a separate list instead of reusing `excludedFolders`: that list is documented and rendered as
// folder-prefix matching, so a file path there reads as a folder that happens to be a file. A
// dedicated exact-path list keeps the semantics unambiguous — one file, matched by full
// vault-relative path, no prefix, no glob.

/**
 * Normalize one user-entered file path into the canonical vault-relative form, or return null when
 * the entry cannot name a file.
 *
 * Steps: trim → backslashes to "/" → collapse repeated slashes → strip a leading "./" → strip
 * leading/trailing slashes. Rejects empty input, a bare "." / "/" (the vault root), and anything
 * still containing a glob character — a glob engine is a footgun here for the same reason the
 * extension filter documents: half-supported globs are worse than none.
 */
export function normalizeExcludedFile(input: string): string | null {
  if (typeof input !== 'string') return null;
  let p = input.trim();
  if (p.length === 0) return null;
  p = p.replace(/\\/g, '/');
  p = p.replace(/\/{2,}/g, '/');
  p = p.replace(/^\.\//, '');
  p = p.replace(/^\/+/, '').replace(/\/+$/, '');
  if (p.length === 0 || p === '.') return null;
  if (/[*?[\]{}]/.test(p)) return null;
  // Reject traversal segments even though matching is exact: an excluded-files entry is a
  // vault-relative path, never a path outside the vault.
  if (p.split('/').includes('..')) return null;
  return p;
}

/**
 * True when `path` is exactly one of the excluded files (vault-relative, "/"-separated, case-sensitive
 * like Obsidian's logical paths). An empty list never excludes anything, and a hand-edited entry is
 * normalized on the fly so data.json stays usable without a migration.
 */
export function isExcludedFile(path: string, files: readonly string[] | undefined): boolean {
  if (!files || files.length === 0) return false;
  for (const raw of files) {
    if (!raw) continue;
    const entry = normalizeExcludedFile(raw);
    if (entry !== null && path === entry) return true;
  }
  return false;
}
