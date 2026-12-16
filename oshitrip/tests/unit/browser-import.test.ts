import { describe, expect, it } from 'vitest';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
// @ts-expect-error plain .mjs maintenance script without type declarations
import { buildBrowserImportRows } from '../../scripts/import-browser-observations.mjs';

const run = promisify(execFile);
const appRoot = path.resolve(__dirname, '../..');

const configured = [{
  id: 'nijigasaki-news',
  kind: 'event-source',
  origin: 'https://www.lovelive-anime.jp',
  path_patterns: ['^/nijigasaki/(?:topics|detail)\\.php$'],
  query_rules: { '/nijigasaki/detail.php': { p: '^01_[0-9]{1,6}$' } },
}];

const item = {
  source_id: 'nijigasaki-news',
  source_url: 'https://www.lovelive-anime.jp/nijigasaki/detail.php?p=01_6810',
  title: '  テスト告知  ',
  body_text: '開催期間：2027年3月1日(月)～3月14日(日)\n開催場所：有楽町マルイ8F',
  observed_at: '2026-12-17T03:07:00+08:00',
  via: 'cloud-browser',
};

describe('browser observation import', () => {
  it('builds an observation with the crawler content_hash and records the import route', () => {
    const [row] = buildBrowserImportRows([item], configured);
    expect(row.observation.content_hash).toBe(createHash('sha256').update(item.body_text).digest('hex'));
    expect(row.observation.title).toBe('テスト告知');
    expect(row.observation.body_text).toBe(item.body_text);
    expect(row.observed_at).toBe('2026-12-16T19:07:00.000Z');
    expect(row.imported_via).toBe('cloud-browser');
    expect(row.source.public_fetch_enabled).toBe(true);
  });

  it('rejects URLs outside the configured source rules', () => {
    for (const source_url of [
      'https://example.com/nijigasaki/detail.php?p=01_6810',
      'https://www.lovelive-anime.jp/nijigasaki/detail.php?p=evil',
      'https://www.lovelive-anime.jp/nijigasaki/detail.php?p=01_6810&extra=1',
      'http://www.lovelive-anime.jp/nijigasaki/detail.php?p=01_6810',
    ]) {
      expect(() => buildBrowserImportRows([{ ...item, source_url }], configured)).toThrow('URL not allowed');
    }
  });

  it('rejects unknown sources, empty bodies and bad timestamps', () => {
    expect(() => buildBrowserImportRows([{ ...item, source_id: 'nope' }], configured)).toThrow('unknown source_id');
    expect(() => buildBrowserImportRows([{ ...item, body_text: ' ' }], configured)).toThrow('title and body_text');
    expect(() => buildBrowserImportRows([{ ...item, observed_at: 'yesterday' }], configured)).toThrow('observed_at');
    expect(() => buildBrowserImportRows([], configured)).toThrow('non-empty');
  });

  it('dry-run validates without writing observations, report or queue', async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'oshitrip-browser-import-'));
    const watched = ['observations.json', 'report.json', 'assistant-queue.json']
      .map(name => path.join(appRoot, 'var/public-crawler', name));
    const before = await Promise.all(watched.map(async file => {
      try { const stat = await fs.stat(file); return `${stat.mtimeMs}:${stat.size}`; }
      catch { return 'missing'; }
    }));
    try {
      const inputPath = path.join(directory, 'input.json');
      await fs.writeFile(inputPath, JSON.stringify([item]));
      const { stdout } = await run('node', ['scripts/import-browser-observations.mjs', inputPath, '--dry-run'], { cwd: appRoot });
      expect(JSON.parse(stdout)).toEqual({ dry_run: true, imported: [item.source_url] });
      const after = await Promise.all(watched.map(async file => {
        try { const stat = await fs.stat(file); return `${stat.mtimeMs}:${stat.size}`; }
        catch { return 'missing'; }
      }));
      expect(after).toEqual(before);
    } finally { await fs.rm(directory, { recursive: true, force: true }); }
  });
});
