import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { readdir, readFile, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import pkg from '../package.json' with { type: 'json' };

const ALLOWED_DIRS = ['src', 'core', 'electron', 'docs', 'scripts', 'test'];
const ALLOWED_ROOT_FILES = new Set([
  'package.json',
  'tsconfig.json',
  'vite.config.ts',
  'index.html',
  'AGENTS.md',
  'README.md',
  'PRODUCT.md',
  'DESIGN.md',
  'agent-cli.mjs',
  'cloud-sync.mjs',
  'cloud-workbench.mjs',
]);
const RELEASE_NOTE_RE = /^更新说明-[^/\\]+\.md$/u;
const BLOCKED_SEGMENTS = new Set([
  'node_modules',
  '.git',
  '.builder-cache',
  '.npm-cache',
  '.memory-runtime',
  '.runtime-real-acceptance',
  '.impeccable',
  'test-output',
  'dist',
  '_hackey',
]);
const ALLOWED_EXTS = new Set([
  '.ts', '.tsx', '.js', '.mjs', '.cjs', '.json', '.css', '.html',
  '.md', '.csv', '.py', '.ps1', '.yml', '.yaml', '.txt', '.d.mts', '.d.ts',
]);
const MAX_FILE_BYTES = 512 * 1024;
const MAX_LIST_ENTRIES = 200;
const MAX_READ_LINES = 200;
const MAX_READ_CHARS = 16000;
const MAX_SEARCH_LIMIT = 50;
const MAX_SEARCH_SCANNED = 600;
const MAX_SEARCH_LINE_CHARS = 160;
const EXPECTED_PKG_NAME = 'storydesk-public';

function isLiveRepoRoot(dir) {
  try {
    const pkgPath = path.join(dir, 'package.json');
    if (!existsSync(pkgPath) || !statSync(pkgPath).isFile()) return false;
    const parsed = JSON.parse(readFileSync(pkgPath, 'utf8'));
    if (parsed?.name !== EXPECTED_PKG_NAME) return false;
    return ['src', 'core', 'electron'].every(sub => {
      const sp = path.join(dir, sub);
      return existsSync(sp) && statSync(sp).isDirectory();
    });
  } catch {
    return false;
  }
}

function modulePathFromUrl(moduleUrl) {
  if (typeof moduleUrl === 'string' && moduleUrl.startsWith('file:')) {
    return fileURLToPath(moduleUrl);
  }
  if (typeof moduleUrl === 'string' && moduleUrl) return path.resolve(moduleUrl);
  return fileURLToPath(import.meta.url);
}

export function resolveStoryDeskSourceRoot(moduleUrl = import.meta.url) {
  const version = pkg.version;
  const envRoot = process.env.STORYDESK_SOURCE_ROOT;
  if (envRoot && typeof envRoot === 'string' && envRoot.trim()) {
    try {
      const resolved = realpathSync(path.resolve(envRoot.trim()));
      if (statSync(resolved).isDirectory()) {
        return { root: resolved, mode: 'env_override', version };
      }
    } catch { /* Fall through to auto-detection. */ }
  }

  const modFile = modulePathFromUrl(moduleUrl);
  const modDir = path.dirname(modFile);
  const segments = modFile.split(/[\\/]/u);
  const asarIdx = segments.findIndex(seg => seg.toLowerCase().endsWith('.asar'));
  const walkStart = asarIdx >= 0
    ? path.dirname(segments.slice(0, asarIdx + 1).join(path.sep))
    : path.resolve(modDir, '..');

  let cur = walkStart;
  for (let depth = 0; depth <= 6; depth++) {
    if (isLiveRepoRoot(cur)) {
      try {
        return { root: realpathSync(cur), mode: 'live_repo', version };
      } catch {
        return { root: cur, mode: 'live_repo', version };
      }
    }
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }

  return { root: path.resolve(modDir, '..'), mode: 'packaged_asar', version };
}

function normalizeRelative(rawPath) {
  if (rawPath === undefined || rawPath === null || rawPath === '') return { ok: true, norm: '' };
  if (typeof rawPath !== 'string' || rawPath.includes('\0')) {
    return { ok: false, message: '路径格式无效。' };
  }
  const replaced = rawPath.trim().replaceAll('\\', '/');
  if (!replaced || replaced === '.') return { ok: true, norm: '' };
  if (path.isAbsolute(replaced) || /^[a-zA-Z]:/u.test(replaced) || replaced.startsWith('/')) {
    return { ok: false, message: '仅允许使用工程内相对路径。' };
  }
  const parts = replaced.split('/').filter(Boolean);
  for (const part of parts) {
    if (part === '.' || part === '..') {
      return { ok: false, message: '禁止路径穿越（.. 或 .）。' };
    }
  }
  return { ok: true, norm: parts.join('/'), parts };
}

function isSensitiveName(name) {
  const lower = name.toLowerCase();
  if (lower.startsWith('.env')) return true;
  if (lower.includes('.bak-')) return true;
  if (lower.endsWith('.pem') || lower.endsWith('.key') || lower.endsWith('.p12')) return true;
  return false;
}

function hasAllowedExt(name) {
  const lower = name.toLowerCase();
  if (lower.endsWith('.d.mts') || lower.endsWith('.d.ts')) return true;
  return ALLOWED_EXTS.has(path.extname(lower));
}

function isAllowedRootFile(name) {
  if (isSensitiveName(name)) return false;
  return ALLOWED_ROOT_FILES.has(name) || RELEASE_NOTE_RE.test(name);
}

function checkAllowedPath(norm, kind = 'any') {
  if (!norm) {
    return kind === 'file' ? { ok: false, message: '请指定要读取的文件路径。' } : { ok: true, parts: [] };
  }
  const parts = norm.split('/');
  for (const part of parts) {
    const lower = part.toLowerCase();
    if (BLOCKED_SEGMENTS.has(lower) || lower.startsWith('release-')) {
      return { ok: false, message: `禁止访问受保护或构建目录：${part}` };
    }
    if (isSensitiveName(part)) {
      return { ok: false, message: `禁止访问敏感或备份文件：${part}` };
    }
  }
  if (parts.length === 1) {
    const top = parts[0];
    if (ALLOWED_DIRS.includes(top)) {
      return kind === 'file' ? { ok: false, message: '目标是目录，请指定具体文件。' } : { ok: true, parts };
    }
    if (isAllowedRootFile(top)) {
      return { ok: true, parts };
    }
    return { ok: false, message: `路径不在工程只读白名单内：${norm}` };
  }
  if (!ALLOWED_DIRS.includes(parts[0])) {
    return { ok: false, message: `目录不在工程只读白名单内：${parts[0]}` };
  }
  const leaf = parts[parts.length - 1];
  if (kind === 'file' && !hasAllowedExt(leaf)) {
    return { ok: false, message: `不允许读取该文件类型：${leaf}` };
  }
  return { ok: true, parts };
}

async function safeResolve(root, mode, norm) {
  const full = norm ? path.resolve(root, ...norm.split('/')) : root;
  const rel = path.relative(root, full);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    return { ok: false, message: '路径超出工程根目录范围。' };
  }
  if (mode === 'packaged_asar') {
    return { ok: true, full };
  }
  try {
    const rootReal = await realpath(root);
    const fullReal = await realpath(full);
    const realRel = path.relative(rootReal, fullReal);
    if (realRel.startsWith('..') || path.isAbsolute(realRel)) {
      return { ok: false, message: '目标路径通过符号链接越出工程根目录。' };
    }
    return { ok: true, full: fullReal };
  } catch (error) {
    if (error?.code === 'ENOENT') return { ok: false, message: `未找到路径：${norm || '.'}` };
    return { ok: false, message: `无法解析路径：${error?.message || '未知错误'}` };
  }
}

async function collectSearchFiles(root, mode, scopeNorm, signal) {
  const files = [];
  if (!scopeNorm) {
    let topEntries = [];
    try { topEntries = await readdir(root, { withFileTypes: true }); } catch { return files; }
    for (const entry of topEntries.sort((a, b) => a.name.localeCompare(b.name))) {
      signal?.throwIfAborted();
      if (entry.isFile() && isAllowedRootFile(entry.name)) {
        files.push(entry.name);
      }
    }
    for (const dir of ALLOWED_DIRS) {
      await walkDir(root, mode, dir, files, signal);
      if (files.length >= MAX_SEARCH_SCANNED) break;
    }
    return files.slice(0, MAX_SEARCH_SCANNED);
  }
  const resolved = await safeResolve(root, mode, scopeNorm);
  if (!resolved.ok) return { error: resolved.message };
  let st;
  try { st = await stat(resolved.full); } catch { return { error: `未找到路径：${scopeNorm}` }; }
  if (st.isFile()) {
    const allowed = checkAllowedPath(scopeNorm, 'file');
    if (!allowed.ok) return { error: allowed.message };
    return [scopeNorm];
  }
  if (st.isDirectory()) {
    await walkDir(root, mode, scopeNorm, files, signal);
    return files.slice(0, MAX_SEARCH_SCANNED);
  }
  return files;
}

async function walkDir(root, mode, relDir, out, signal) {
  if (out.length >= MAX_SEARCH_SCANNED) return;
  signal?.throwIfAborted();
  const resolved = await safeResolve(root, mode, relDir);
  if (!resolved.ok) return;
  let entries;
  try { entries = await readdir(resolved.full, { withFileTypes: true }); } catch { return; }
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (out.length >= MAX_SEARCH_SCANNED) return;
    signal?.throwIfAborted();
    if (entry.isSymbolicLink()) continue;
    const lower = entry.name.toLowerCase();
    if (BLOCKED_SEGMENTS.has(lower) || lower.startsWith('release-') || isSensitiveName(entry.name)) continue;
    const childRel = `${relDir}/${entry.name}`;
    if (entry.isDirectory()) {
      await walkDir(root, mode, childRel, out, signal);
    } else if (entry.isFile() && hasAllowedExt(entry.name)) {
      out.push(childRel);
    }
  }
}

export async function readStoryDeskSource(args = {}, { signal, moduleUrl = import.meta.url } = {}) {
  signal?.throwIfAborted();
  const op = args?.op;
  if (!['list', 'search', 'read'].includes(op)) {
    return { status: 'denied', message: '不支持的操作类型，请使用 list、search 或 read。' };
  }
  const { root, mode, version } = resolveStoryDeskSourceRoot(moduleUrl);
  const normRes = normalizeRelative(args?.path);
  if (!normRes.ok) return { status: 'denied', message: normRes.message };
  const norm = normRes.norm;

  if (op === 'list') {
    if (!norm) {
      const directories = [];
      const files = [];
      let topEntries = [];
      try { topEntries = await readdir(root, { withFileTypes: true }); } catch (error) {
        return { status: 'failed', message: `无法读取工程根目录：${error?.message || '未知错误'}` };
      }
      for (const entry of topEntries.sort((a, b) => a.name.localeCompare(b.name))) {
        if (entry.isSymbolicLink()) continue;
        if (entry.isDirectory() && ALLOWED_DIRS.includes(entry.name)) {
          directories.push(entry.name);
        } else if (entry.isFile() && isAllowedRootFile(entry.name)) {
          const st = await stat(path.join(root, entry.name)).catch(() => null);
          files.push({ name: entry.name, path: entry.name, type: 'file', ...(st ? { size: st.size } : {}) });
        }
      }
      return {
        status: 'completed',
        version,
        sourceMode: mode,
        rootLabel: '_小说管理程序',
        directories,
        files,
      };
    }

    const allowed = checkAllowedPath(norm, 'any');
    if (!allowed.ok) return { status: 'denied', message: allowed.message };
    const resolved = await safeResolve(root, mode, norm);
    if (!resolved.ok) return { status: 'denied', message: resolved.message };
    let st;
    try { st = await stat(resolved.full); } catch { return { status: 'denied', message: `未找到目录：${norm}` }; }
    if (!st.isDirectory()) return { status: 'denied', message: `目标不是目录：${norm}` };
    const rawEntries = await readdir(resolved.full, { withFileTypes: true });
    const entries = [];
    for (const entry of rawEntries.sort((a, b) => a.name.localeCompare(b.name))) {
      signal?.throwIfAborted();
      if (entry.isSymbolicLink()) continue;
      const lower = entry.name.toLowerCase();
      if (BLOCKED_SEGMENTS.has(lower) || lower.startsWith('release-') || isSensitiveName(entry.name)) continue;
      const childRel = `${norm}/${entry.name}`;
      if (entry.isDirectory()) {
        entries.push({ name: entry.name, path: childRel, type: 'dir' });
      } else if (entry.isFile() && hasAllowedExt(entry.name)) {
        const cst = await stat(path.join(resolved.full, entry.name)).catch(() => null);
        entries.push({ name: entry.name, path: childRel, type: 'file', ...(cst ? { size: cst.size } : {}) });
      }
    }
    const truncated = entries.length > MAX_LIST_ENTRIES;
    return {
      status: 'completed',
      version,
      sourceMode: mode,
      path: norm,
      total: entries.length,
      truncated,
      entries: entries.slice(0, MAX_LIST_ENTRIES),
    };
  }

  if (op === 'search') {
    const query = typeof args?.query === 'string' ? args.query.trim() : '';
    if (!query || query.length > 160) {
      return { status: 'denied', message: 'search 需要提供 1–160 字符的 query 关键词。' };
    }
    if (norm) {
      const allowed = checkAllowedPath(norm, 'any');
      if (!allowed.ok) return { status: 'denied', message: allowed.message };
    }
    const limit = Number.isInteger(args?.limit) ? Math.max(1, Math.min(MAX_SEARCH_LIMIT, args.limit)) : 25;
    const files = await collectSearchFiles(root, mode, norm, signal);
    if (!Array.isArray(files)) return { status: 'denied', message: files.error };
    const needle = query.toLowerCase();
    const matches = [];
    let scannedFiles = 0;
    let totalMatches = 0;
    for (const relFile of files) {
      signal?.throwIfAborted();
      const resolved = await safeResolve(root, mode, relFile);
      if (!resolved.ok) continue;
      const st = await stat(resolved.full).catch(() => null);
      if (!st || !st.isFile() || st.size > MAX_FILE_BYTES) continue;
      let text;
      try { text = await readFile(resolved.full, 'utf8'); } catch { continue; }
      scannedFiles++;
      const lines = text.split(/\r?\n/u);
      for (let i = 0; i < lines.length; i++) {
        if (lines[i].toLowerCase().includes(needle)) {
          totalMatches++;
          if (matches.length < limit) {
            matches.push({
              path: relFile,
              line: i + 1,
              text: lines[i].trim().slice(0, MAX_SEARCH_LINE_CHARS),
            });
          }
        }
      }
    }
    return {
      status: 'completed',
      version,
      sourceMode: mode,
      query,
      scope: norm || '(all)',
      scannedFiles,
      totalMatches,
      truncated: totalMatches > matches.length,
      matches,
    };
  }

  // op === 'read'
  const allowed = checkAllowedPath(norm, 'file');
  if (!allowed.ok) return { status: 'denied', message: allowed.message };
  const resolved = await safeResolve(root, mode, norm);
  if (!resolved.ok) return { status: 'denied', message: resolved.message };
  let st;
  try { st = await stat(resolved.full); } catch { return { status: 'denied', message: `未找到文件：${norm}` }; }
  if (!st.isFile()) return { status: 'denied', message: `目标不是文件：${norm}` };
  if (st.size > MAX_FILE_BYTES) {
    return { status: 'denied', message: `文件超过只读大小上限（${MAX_FILE_BYTES} 字节）：${norm}` };
  }
  const text = await readFile(resolved.full, 'utf8');
  const allLines = text.split(/\r?\n/u);
  const totalLines = allLines.length;
  const startLine = Number.isInteger(args?.startLine) && args.startLine >= 1 ? args.startLine : 1;
  const requestedEnd = Number.isInteger(args?.endLine) && args.endLine >= startLine
    ? args.endLine
    : startLine + 149;
  const cappedEnd = Math.min(totalLines, requestedEnd, startLine + MAX_READ_LINES - 1);

  if (startLine > totalLines) {
    return {
      status: 'completed',
      version,
      sourceMode: mode,
      path: norm,
      totalLines,
      startLine,
      endLine: totalLines,
      truncated: false,
      nextStartLine: null,
      content: '',
    };
  }

  const outLines = [];
  let charCount = 0;
  let actualEnd = startLine - 1;
  for (let ln = startLine; ln <= cappedEnd; ln++) {
    const formatted = `L${ln}: ${allLines[ln - 1]}`;
    const addLen = formatted.length + (outLines.length ? 1 : 0);
    if (outLines.length > 0 && charCount + addLen > MAX_READ_CHARS) break;
    outLines.push(formatted);
    charCount += addLen;
    actualEnd = ln;
  }
  const truncated = actualEnd < totalLines;
  return {
    status: 'completed',
    version,
    sourceMode: mode,
    path: norm,
    totalLines,
    startLine,
    endLine: actualEnd,
    truncated,
    nextStartLine: truncated ? actualEnd + 1 : null,
    content: outLines.join('\n'),
  };
}

export function _testOnlyHelper() {
  return { ALLOWED_DIRS, BLOCKED_SEGMENTS, ALLOWED_ROOT_FILES, pathToFileURL, readdirSync };
}
