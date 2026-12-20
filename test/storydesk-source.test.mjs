import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import pkg from '../package.json' with { type: 'json' };
import { resolveStoryDeskSourceRoot, readStoryDeskSource } from '../core/storydesk-source.mjs';
import { addCapabilityTools } from '../core/cowriting-capabilities.mjs';

const repoRoot = path.resolve(import.meta.dirname, '..');

test('resolveStoryDeskSourceRoot resolves live repo both from dev path and simulated app.asar path', () => {
  const dev = resolveStoryDeskSourceRoot(pathToFileURL(path.join(repoRoot, 'core', 'storydesk-source.mjs')).href);
  assert.equal(dev.mode, 'live_repo');
  assert.equal(dev.version, pkg.version);
  assert.equal(path.resolve(dev.root).toLowerCase(), path.resolve(repoRoot).toLowerCase());

  const asarUrl = pathToFileURL(path.join(repoRoot, 'release-2.2.22', 'win-unpacked', 'resources', 'app.asar', 'core', 'storydesk-source.mjs')).href;
  const fromAsar = resolveStoryDeskSourceRoot(asarUrl);
  assert.equal(fromAsar.mode, 'live_repo');
  assert.equal(path.resolve(fromAsar.root).toLowerCase(), path.resolve(repoRoot).toLowerCase());
});

test('readStoryDeskSource supports list, search, and paginated read', async () => {
  const rootList = await readStoryDeskSource({ op: 'list' });
  assert.equal(rootList.status, 'completed');
  assert.equal(rootList.version, pkg.version);
  assert.ok(rootList.directories.includes('core'));
  assert.ok(rootList.directories.includes('src'));
  assert.ok(!rootList.directories.includes('node_modules'));
  assert.ok(rootList.files.some(f => f.name === 'package.json'));

  const coreList = await readStoryDeskSource({ op: 'list', path: 'core' });
  assert.equal(coreList.status, 'completed');
  assert.ok(coreList.entries.some(e => e.path === 'core/storydesk-source.mjs'));
  assert.ok(!coreList.entries.some(e => e.name.includes('.bak-')));

  const searchRes = await readStoryDeskSource({ op: 'search', path: 'core', query: 'readStoryDeskSource', limit: 10 });
  assert.equal(searchRes.status, 'completed');
  assert.ok(searchRes.matches.some(m => m.path === 'core/storydesk-source.mjs'));

  const readPkg = await readStoryDeskSource({ op: 'read', path: 'package.json', startLine: 1, endLine: 10 });
  assert.equal(readPkg.status, 'completed');
  assert.equal(readPkg.startLine, 1);
  assert.equal(readPkg.endLine, 10);
  assert.equal(readPkg.truncated, true);
  assert.equal(readPkg.nextStartLine, 11);
  assert.ok(readPkg.content.includes(`"version": "${pkg.version}"`));
  assert.ok(readPkg.content.startsWith('L1: '));
});

test('readStoryDeskSource denies traversal, blocked dirs, backups, and sensitive names', async () => {
  const blocked = [
    { op: 'read', path: '../AGENTS.md' },
    { op: 'list', path: 'node_modules' },
    { op: 'list', path: 'release-2.2.22' },
    { op: 'list', path: '.memory-runtime' },
    { op: 'list', path: 'test-output' },
    { op: 'read', path: 'core/workspace.mjs.bak-20261123' },
    { op: 'read', path: '.env' },
    { op: 'read', path: 'core/foo.pem' },
    { op: 'search', path: 'release-2.2.22', query: 'version' },
    { op: 'read', path: 'E:/Windows/win.ini' },
  ];
  for (const args of blocked) {
    const res = await readStoryDeskSource(args);
    assert.equal(res.status, 'denied', `Expected denied for ${JSON.stringify(args)}, got ${res.status}`);
  }
});

test('addCapabilityTools exposes appVersion, sourceCode, and read_storydesk_source on desktop only', async () => {
  const desktopTools = [];
  const lookups = [];
  const controller = new AbortController();
  const caps = addCapabilityTools(desktopTools, {
    desktop: true,
    canPrepareNeon: false,
    searchable: false,
    words: '查一下你的版本号和源码工具',
    workspace: {},
    signal: controller.signal,
    lookups,
    onPreparedReview: () => {},
    onWebPage: () => {},
  });

  assert.equal(caps.appVersion, pkg.version);
  assert.equal(caps.productName, pkg.productName || '章间');
  assert.ok(caps.desktopActions.sourceCode);

  const capTool = desktopTools.find(t => t.name === 'get_agent_capabilities');
  const capResp = JSON.parse((await capTool.execute('c1', {})).content[0].text);
  assert.equal(capResp.appVersion, pkg.version);
  assert.ok(capResp.tools.some(t => t.name === 'read_storydesk_source'));
  assert.ok(capResp.conditions.some(c => c.name === 'read_storydesk_source' && c.registered === true));
  assert.ok(capResp.conditions.some(c => c.name === 'read_storydesk_interface' && c.registered === true));
  const extCond = capResp.conditions.find(c => c.name === 'propose_writing_extension');
  assert.ok(extCond && extCond.condition.includes('写作规范') && extCond.condition.includes('文风卡'));

  const srcTool = desktopTools.find(t => t.name === 'read_storydesk_source');
  assert.ok(srcTool);
  const srcResp = JSON.parse((await srcTool.execute('s1', { op: 'read', path: 'package.json', startLine: 1, endLine: 5 })).content[0].text);
  assert.equal(srcResp.status, 'completed');
  assert.ok(srcResp.content.includes(pkg.version));
  assert.ok(lookups.some(l => l.title === '查阅章间工程源码'));

  const nonDesktopTools = [];
  addCapabilityTools(nonDesktopTools, {
    desktop: false,
    canPrepareNeon: false,
    searchable: false,
    words: 'hello',
    workspace: {},
    signal: controller.signal,
    lookups: [],
    onPreparedReview: () => {},
    onWebPage: () => {},
  });
  assert.ok(!nonDesktopTools.some(t => t.name === 'read_storydesk_source'));
});
