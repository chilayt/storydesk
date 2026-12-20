import fs from 'node:fs/promises';
import path from 'node:path';
import { AppError, atomicJson, decode, hash, stamp } from './io.mjs';

export const snapshotName = '已确认资料.json';
export const returnsName = '云端回传';
const uuid = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}';
const workId = new RegExp('^work_' + uuid + '$', 'i');
const proposalId = new RegExp('^cloud_' + uuid + '$', 'i');
const stableId = value => typeof value === 'string' && /^[A-Za-z\d][A-Za-z\d_-]{0,109}$/u.test(value);
const hex = /^[\da-f]{64}$/u;
const date = value => typeof value === 'string' && Number.isFinite(Date.parse(value));
const plain = (value, max) => typeof value === 'string' && value.trim().length > 0 && value.length <= max && !value.includes('\0');
export const maxSnapshotBytes = 16 * 1024 * 1024;

function invalid(message) { throw new AppError('VALIDATION', message); }

export function validateCloudSnapshot(input) {
  if (input?.schema !== 1 || !workId.test(input.workId) || !plain(input.name, 160) ||
      !Array.isArray(input.documents) || input.documents.length > 2000) invalid('云端确认资料格式无效。');
  const docs = new Set(), chapters = new Set();
  for (const doc of input.documents) {
    if (!doc || !stableId(doc.id) || docs.has(doc.id) || !plain(doc.title, 240) ||
        !['chapter', 'setting'].includes(doc.kind) || !stableId(doc.approvalId) ||
        !date(doc.approvedAt) || !hex.test(doc.hash) || !plain(doc.bytes, maxSnapshotBytes)) invalid('云端确认资料条目无效。');
    if (doc.kind === 'chapter') {
      if (!Number.isInteger(doc.chapter) || doc.chapter < 1 || doc.chapter > 999999 || chapters.has(doc.chapter)) invalid('云端正文的章序无效或重复。');
      chapters.add(doc.chapter);
    }
    docs.add(doc.id);
    const bytes = Buffer.from(doc.bytes, 'base64');
    if (bytes.toString('base64') !== doc.bytes || hash(bytes) !== doc.hash) invalid('云端确认原文校验失败。');
    decode(bytes);
  }
  return input;
}

export function validateCloudProposal(value) {
  if (value?.schema !== 1 || !proposalId.test(value.id) || !workId.test(value.workId) || !date(value.createdAt) ||
      !['draft', 'suggestion'].includes(value.kind) || !plain(value.title, 160) || !plain(value.text, 30000) ||
      (value.target === null ? false : !stableId(value.target?.id) || !hex.test(value.target?.hash))) invalid('云端待核对资料无效。');
  return { schema: 1, id: value.id, workId: value.workId, kind: value.kind, title: value.title, text: value.text,
    createdAt: value.createdAt, target: value.target && { id: value.target.id, hash: value.target.hash } };
}

export function newCloudProposal({ id, work, kind, title, text, target }) {
  return validateCloudProposal({ schema: 1, id, workId: work, kind, title, text, target, createdAt: stamp() });
}

export async function readExchangeJson(file, max = maxSnapshotBytes) {
  const handle = await fs.open(file, 'r');
  try {
    if ((await handle.stat()).size > max) invalid('同步文件超过大小限制。');
    const bytes = await handle.readFile();
    if (bytes.length > max) invalid('同步文件超过大小限制。');
    return JSON.parse(decode(bytes).text);
  } finally { await handle.close(); }
}

export async function writeSnapshot(exchange, snapshot) {
  validateCloudSnapshot(snapshot);
  if (Buffer.byteLength(JSON.stringify(snapshot, null, 2)) > maxSnapshotBytes) invalid('已确认资料超过同步快照大小限制。');
  await atomicJson(path.join(exchange, snapshotName), snapshot);
}

export function proposalFilename(id) {
  if (!proposalId.test(id)) invalid('待核对编号无效。');
  return id + '.json';
}
