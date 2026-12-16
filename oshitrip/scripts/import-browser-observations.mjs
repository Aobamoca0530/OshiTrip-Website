// Import official-page bodies read in a real browser into the crawler's
// observation cache, for sources the disposable crawler browser cannot reach
// from this network (e.g. lovelive-anime.jp answering 403 to the cloud IP
// while a normal browser reads it fine).
//
// Input: a JSON file with an array of
//   { source_id, source_url, title, body_text, observed_at, via }
// where body_text is the article text as actually read in the browser and
// observed_at is when it was read. The import validates the URL against the
// configured source rules, computes content_hash exactly like the crawler
// (sha256 of body_text), records the import route on the row, and puts the
// items into assistant-queue.json for manual translation and review.
// It never claims the crawler fetched the page: report.json source entries
// are marked transport "browser-import".
import fs from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { allowedUrl, observationSchema } from './crawler/core.mjs';
import { WORKFLOW_VERSION } from './crawler/workflow.mjs';

export function buildBrowserImportRows(input, configured) {
  if (!Array.isArray(input) || !input.length) throw new Error('Input must be a non-empty JSON array');
  return input.map((item, index) => {
    const source = configured.find(s => s.id === item.source_id);
    if (!source) throw new Error(`#${index}: unknown source_id ${item.source_id}`);
    if (!allowedUrl(item.source_url, source)) throw new Error(`#${index}: URL not allowed for ${source.id}: ${item.source_url}`);
    if (!item.title?.trim() || !item.body_text?.trim()) throw new Error(`#${index}: title and body_text are required`);
    if (!item.observed_at || Number.isNaN(Date.parse(item.observed_at))) throw new Error(`#${index}: observed_at must be an ISO timestamp`);
    const observation = observationSchema.parse({
      kind: source.kind || 'event-source',
      source_url: item.source_url,
      title: item.title.trim(),
      body_text: item.body_text,
      event_links: item.event_links || [],
      release_on: item.release_on || null,
      skus: [], edition_mentions: [], event_mentions: [], lottery_mentions: [],
      windows: [], retailer_mentions: [], benefit_mentions: [], social_links: [],
      content_hash: createHash('sha256').update(item.body_text).digest('hex'),
      images: item.images || [],
      image_reviews: [],
    });
    return {
      source: { ...source, public_fetch_enabled: true },
      observation,
      observed_at: new Date(item.observed_at).toISOString(),
      imported_via: item.via || 'browser',
    };
  });
}

async function main() {
  const inputPath = process.argv[2];
  if (!inputPath) throw new Error('Usage: node scripts/import-browser-observations.mjs <input.json>');
  const dryRun = process.argv.includes('--dry-run');

  const configured = JSON.parse(await fs.readFile('scripts/crawler/sources.json', 'utf8'));
  const input = JSON.parse(await fs.readFile(inputPath, 'utf8'));
  const rows = buildBrowserImportRows(input, configured);

  const observationsPath = 'var/public-crawler/observations.json';
  const existing = JSON.parse(await fs.readFile(observationsPath, 'utf8').catch(() => '[]'));
  const importedUrls = new Set(rows.map(r => r.observation.source_url));
  const merged = [...existing.filter(r => !importedUrls.has(r.observation.source_url)), ...rows];

  const reportPath = 'var/public-crawler/report.json';
  const report = JSON.parse(await fs.readFile(reportPath, 'utf8').catch(() => '{"sources":[]}'));
  const stamp = new Date().toISOString();
  report.checked_at = stamp;
  report.sources = report.sources || [];
  for (const sourceId of new Set(rows.map(r => r.source.id))) {
    const entry = {
      id: sourceId, transport: 'browser-import', browser_mode: 'headed',
      status: 'browser-import', robots: 'not-checked',
      pages: rows.filter(r => r.source.id === sourceId).length,
      index_pages: 0, scope: 'full', continuation: false,
      discovered: rows.filter(r => r.source.id === sourceId).length,
      deferred_urls: [], excluded: 0, errors: [], access_diagnostics: [],
      checked_at: stamp,
    };
    const at = report.sources.findIndex(s => s.id === sourceId);
    if (at >= 0) report.sources[at] = entry; else report.sources.push(entry);
  }

  const queue = {
    workflow_version: WORKFLOW_VERSION,
    contract_command: 'pnpm maintain:public --contract',
    checked_at: stamp,
    scope: 'full',
    historical_pending: 0,
    items: rows.map(r => ({ source: r.source, observation: r.observation, observed_at: r.observed_at, imported_via: r.imported_via })),
    missing_observations: [],
  };

  if (dryRun) {
    console.log(JSON.stringify({ dry_run: true, imported: rows.map(r => r.observation.source_url) }, null, 2));
  } else {
    await fs.mkdir('var/public-crawler', { recursive: true });
    await fs.writeFile(observationsPath, JSON.stringify(merged, null, 2) + '\n');
    await fs.writeFile(reportPath, JSON.stringify(report, null, 2) + '\n');
    await fs.writeFile('var/public-crawler/assistant-queue.json', JSON.stringify(queue, null, 2) + '\n');
    console.log(JSON.stringify({ imported: rows.length, urls: [...importedUrls], queue: 'var/public-crawler/assistant-queue.json' }, null, 2));
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
