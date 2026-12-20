import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fixture, output } from './helpers.mjs';
import { ExternalDirectories } from '../core/external-directories.mjs';
import { requestedLocalFolder } from '../core/external-directory-tools.mjs';

test('a named local directory can be read in a turn without adding a persistent grant', async t => {
  const request = '再打开刚才那个目录，看看它的地图。';
  assert.equal(requestedLocalFolder({ authorRequest: request, drive: 'E', folderName: '虚构图册' }, request,
    ['在 E 盘找早期资料。', '那个目录叫 虚构图册。'], path.win32), 'E:\\虚构图册');
  assert.throws(() => requestedLocalFolder({ authorRequest: request, drive: 'E', folderName: '别的资料' }, request,
    ['E盘 虚构图册'], path.win32), { code: 'NEEDS_LOCATION' });
  assert.throws(() => requestedLocalFolder({ authorRequest: request, localPath: 'E:\\虚构' }, request,
    ['E:\\虚构图册'], path.win32), { code: 'NEEDS_LOCATION' });
  const book = await fixture('external-direct');
  t.after(book.close);
  const root = await fs.mkdtemp(path.join(output, 'external-direct-source-'));
  const file = '旧地图.html';
  const map = '<title>虚构旧城区</title>';
  await fs.writeFile(path.join(root, file), map);
  const registry = path.join(root, '.profile', 'dirs.json');
  const owner = new ExternalDirectories(book.workspace, registry);
  const turn = owner.forTurn();
  const grant = await turn.openDirect(root);
  assert.equal(grant.direct, true);
  assert.deepEqual(await owner.rows(), []);
  assert.deepEqual(await owner.forTurn().rows(), []);
  const read = await turn.read(grant.id, file);
  assert.equal(read.excerpt, map);
  const args = { directoryId: grant.id, files: [read] };
  await assert.rejects(turn.prepare({ ...args, operation: 'trash' }), { code: 'READ_ONLY' });
  const copy = await turn.prepare({ ...args, operation: 'copy' });
  await turn.rememberApproval(copy);
  const restarted = new ExternalDirectories(book.workspace, registry);
  assert.deepEqual(await restarted.rows(), []);
  const approval = await restarted.forApproval(copy);
  const receipt = await approval.apply(copy, () => []);
  assert.equal(await book.read(receipt.destinations[0]), map);
  await approval.finishApproval(copy);
  await assert.rejects(restarted.forApproval(copy), { code: 'PATH' });
});

test('external grants are local to a work, respect paths and read-only access, and support paginated content', async t => {
  const book = await fixture('external-scope');
  const other = await fixture('external-other');
  t.after(async () => { await book.close(); await other.close(); });
  const parent = await fs.mkdtemp(path.join(output, 'external-access-'));
  const root = path.join(parent, '早期地图');
  await fs.mkdir(path.join(root, '手稿'), { recursive: true });
  await fs.writeFile(path.join(root, '手稿', '路线.txt'), '初稿。'.repeat(4500));
  await fs.writeFile(path.join(root, '.env'), '这是用于检测忽略的虚构内容');
  await fs.writeFile(path.join(parent, '无关资料.md'), '不要出现在测试结果里');
  let canLink = true;
  try { await fs.symlink(parent, path.join(root, '链接'), 'junction'); }
  catch (failure) { if (!['EPERM', 'EACCES'].includes(failure.code)) throw failure; canLink = false; }
  const settings = path.join(parent, 'profile', 'directories.json');
  const access = new ExternalDirectories(book.workspace, settings);
  const [directory] = await access.grant(root, false);
  assert.equal((await access.list(directory.id)).entries.map(row => row.path).join(), '手稿');
  const page = await access.read(directory.id, '手稿/路线.txt');
  const rest = await access.read(directory.id, '手稿/路线.txt', page.nextOffset, page.sourceHash);
  assert.equal(page.excerpt + rest.excerpt, '初稿。'.repeat(4500));
  await assert.rejects(access.read(directory.id, '../无关资料.md'), { code: 'PATH' });
  await assert.rejects(access.read(directory.id, '.env'), { code: 'PATH' });
  if (canLink) await assert.rejects(access.read(directory.id, '链接/无关资料.md'), { code: 'PATH' });
  await assert.rejects(access.prepare({ operation: 'edit', directoryId: directory.id,
    files: [{ path: page.path, sourceHash: page.sourceHash }], before: '初稿。', after: '改稿。' }), { code: 'READ_ONLY' });
  assert.deepEqual(await new ExternalDirectories(other.workspace, settings).rows(), []);
  assert.deepEqual(await access.update(directory.id, null), []);
  await assert.rejects(access.read(directory.id, page.path), { code: 'PATH' });
});

test('external plans preserve the originals when copying, refuse stale changes, and keep a backup when editing', async t => {
  const book = await fixture('external-actions');
  t.after(book.close);
  const root = await fs.mkdtemp(path.join(output, 'external-material-'));
  const map = '<!doctype html><title>虚构潮港</title><p>北桥</p>';
  const name = '初版设定.txt';
  const original = Buffer.from('\uFEFF南岸旧渡口。\r\n扳闸之后水位下降。\r\n', 'utf16le');
  await fs.writeFile(path.join(root, name), original);
  await fs.writeFile(path.join(root, '路线图.html'), map);
  const access = new ExternalDirectories(book.workspace, path.join(root, '.profile', 'dirs.json'));
  const [directory] = await access.grant(root, true);
  const references = await Promise.all([name, '路线图.html'].map(file => access.read(directory.id, file)));
  const copy = await access.prepare({ operation: 'copy', directoryId: directory.id,
    files: references.map(row => ({ path: row.path, sourceHash: row.sourceHash, kind: 'setting' })) });
  const receipt = await access.apply(copy, () => []);
  assert.equal(receipt.destinations.length, 2);
  assert.equal(await book.read(receipt.destinations[0]), '南岸旧渡口。\r\n扳闸之后水位下降。\r\n');
  assert.equal(await book.read(receipt.destinations[1]), map);
  assert.deepEqual(await fs.readFile(path.join(root, name)), original);
  const projectCopy = book.workspace.documents.find(doc => doc.path === receipt.destinations[0]);
  assert.equal(projectCopy.kind, 'setting');
  assert.equal(book.workspace.documents.find(doc => doc.path === receipt.destinations[1]).kind, 'attachment');

  const edit = await access.prepare({ operation: 'edit', directoryId: directory.id, files: [references[0]],
    before: '南岸旧渡口。', after: '南岸新渡口。' });
  const updated = await access.apply(edit, () => []);
  assert.deepEqual(await fs.readFile(path.join(book.root, updated.backup)), original);
  assert.equal((await access.read(directory.id, name)).excerpt, '南岸新渡口。\r\n扳闸之后水位下降。\r\n');
  assert.deepEqual((await access.apply(edit, () => [])).destinations, []);
  await assert.rejects(access.apply(copy, () => []), { code: 'CONFLICT' });

  const current = await access.read(directory.id, name);
  const merge = await access.prepare({ operation: 'merge', directoryId: directory.id, files: [current],
    documentId: projectCopy.id, targetHash: projectCopy.hash, before: '南岸旧渡口。', after: '南岸采纳旧稿新命名。' });
  await access.apply(merge, () => []);
  assert.match(await book.read(projectCopy.path), /南岸采纳旧稿新命名/u);
  const trash = await access.prepare({ operation: 'trash', directoryId: directory.id, files: [current] });
  await access.update(directory.id, false);
  await assert.rejects(access.apply(trash, () => [], () => assert.fail('不得把只读资料送回收站')), { code: 'READ_ONLY' });
  await assert.rejects(access.apply(edit, () => []), { code: 'READ_ONLY' });
});
