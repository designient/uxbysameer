import { readFileSync, writeFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const contentPath = resolve(root, 'src/js/data/content.js');
const knowledgePath = resolve(root, 'src/js/data/agentKnowledge.md');

const patternCycle = ['stripes', 'dots', 'checker'];
const colorCycle = [
  ['#4b22d6', '#f5b8f0'],
  ['#111111', '#63d8ea'],
  ['#ff6a2b', '#ffd84a'],
];

function fail(msg) {
  console.error(`newsletter:add error: ${msg}`);
  process.exit(1);
}

function htmlDecode(s) {
  return String(s)
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>');
}

function escapeJsSingle(s) {
  return String(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

function cleanSpaces(s) {
  return String(s).replace(/\s+/g, ' ').trim();
}

function getMeta(html, key) {
  const byProp = new RegExp(`<meta[^>]+property=["']${key}["'][^>]+content=["']([^"']+)["'][^>]*>`, 'i');
  const byName = new RegExp(`<meta[^>]+name=["']${key}["'][^>]+content=["']([^"']+)["'][^>]*>`, 'i');
  return html.match(byProp)?.[1] || html.match(byName)?.[1] || '';
}

function formatDate(raw) {
  const m = cleanSpaces(raw).match(/^([A-Za-z]{3,9})\s+(\d{1,2}),\s*(\d{4})$/);
  if (!m) return raw;
  const dt = new Date(`${m[1]} ${m[2]}, ${m[3]} UTC`);
  if (Number.isNaN(dt.getTime())) return raw;
  const mon = dt.toLocaleString('en-US', { month: 'short', timeZone: 'UTC' });
  const day = dt.getUTCDate();
  const year = dt.getUTCFullYear();
  return `${mon} ${day}, ${year}`;
}

function extractArticle(html, url) {
  const title =
    htmlDecode(cleanSpaces(getMeta(html, 'og:title'))) ||
    htmlDecode(cleanSpaces(html.match(/<title>([^<]+)<\/title>/i)?.[1] || ''));
  const dateRaw =
    cleanSpaces(html.match(/Published\s+([A-Za-z]{3,9}\s+\d{1,2},\s+\d{4})/i)?.[1] || '') ||
    cleanSpaces(html.match(/"datePublished":"([^"]+)"/i)?.[1] || '');
  const date = dateRaw.includes('T') ? formatDate(new Date(dateRaw).toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })) : formatDate(dateRaw);

  const ogDesc = htmlDecode(cleanSpaces(getMeta(html, 'og:description')));
  const leadPara = htmlDecode(
    cleanSpaces(
      html
        .match(/<p[^>]*>([^<]{80,500})<\/p>/i)?.[1]
        ?.replace(/<[^>]*>/g, '') || ''
    )
  );
  const dekSource = ogDesc || leadPara;
  const dek = dekSource.length > 190 ? `${dekSource.slice(0, 187).trim()}...` : dekSource;

  if (!title) fail(`could not extract title from ${url}`);
  if (!date) fail(`could not extract published date from ${url}`);
  if (!dek) fail(`could not extract summary/dek from ${url}`);

  return { title, date, dek, url };
}

function parseCurrentEditions(contentText) {
  const editionMatch = contentText.match(/editions:\s*\[([\s\S]*?)\n\s*\],\n\};/);
  if (!editionMatch) fail('could not locate newsletter.editions in content.js');
  const urls = [...editionMatch[1].matchAll(/url:\s*'([^']+)'/g)].map((m) => m[1]);
  return { urls };
}

function nextArt(existingCount, offset) {
  const i = (existingCount + offset) % patternCycle.length;
  return { pattern: patternCycle[i], colors: colorCycle[i] };
}

function editionObject(entry, art) {
  return `    {\n      date: '${escapeJsSingle(entry.date)}',\n      title: '${escapeJsSingle(entry.title)}',\n      dek: '${escapeJsSingle(entry.dek)}',\n      url: '${escapeJsSingle(entry.url)}',\n      art: { pattern: '${art.pattern}', colors: ['${art.colors[0]}', '${art.colors[1]}'] },\n    },\n`;
}

function prependEditions(contentText, entries) {
  const marker = '  editions: [\n';
  const at = contentText.indexOf(marker);
  if (at < 0) fail('could not find editions array marker');
  const insertion = entries.map((e) => e.rendered).join('');
  return `${contentText.slice(0, at + marker.length)}${insertion}${contentText.slice(at + marker.length)}`;
}

function prependKnowledgeBullets(md, entries) {
  const section = '## Newsletter (/newsletter)';
  const start = md.indexOf(section);
  if (start < 0) fail('could not find Newsletter section in agentKnowledge.md');
  const nameLine = '- Name: UXBYSAMEER Weekly AI Digest, published on LinkedIn. Honest takes on new AI models, tools and shifts, and whether they\'re actually worth checking. Each edition ends with Sameer\'s take and the caveats.';
  const nameAt = md.indexOf(nameLine, start);
  if (nameAt < 0) fail('could not find newsletter name line in agentKnowledge.md');
  const insertAt = nameAt + nameLine.length + 1;
  const bullets = entries
    .map((e) => `- ${e.date} — "${e.title}" ${e.dek} ${e.url}`)
    .join('\n');
  return `${md.slice(0, insertAt)}${bullets}\n${md.slice(insertAt)}`;
}

async function fetchHtml(url) {
  const res = await fetch(url, {
    headers: {
      'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
      accept: 'text/html,application/xhtml+xml',
    },
  });
  if (!res.ok) fail(`fetch failed for ${url} (${res.status})`);
  return res.text();
}

async function main() {
  const urls = process.argv.slice(2).map((s) => s.trim()).filter(Boolean);
  if (!urls.length) fail('usage: npm run newsletter:add -- <linkedin-url> [more-urls...]');

  const contentText = readFileSync(contentPath, 'utf8');
  const knowledgeText = readFileSync(knowledgePath, 'utf8');
  const { urls: existingUrls } = parseCurrentEditions(contentText);

  const newEntries = [];
  for (const url of urls) {
    if (!/^https:\/\/www\.linkedin\.com\/pulse\//.test(url)) fail(`not a LinkedIn pulse URL: ${url}`);
    if (existingUrls.includes(url)) {
      console.log(`skip (already exists): ${url}`);
      continue;
    }
    const html = await fetchHtml(url);
    const entry = extractArticle(html, url);
    const art = nextArt(existingUrls.length, newEntries.length);
    newEntries.push({ ...entry, art, rendered: editionObject(entry, art) });
  }

  if (!newEntries.length) {
    console.log('no new editions to add');
    return;
  }

  const nextContent = prependEditions(contentText, newEntries);
  const nextKnowledge = prependKnowledgeBullets(knowledgeText, newEntries);
  writeFileSync(contentPath, nextContent);
  writeFileSync(knowledgePath, nextKnowledge);

  console.log('\nadded editions:');
  for (const e of newEntries) {
    console.log(`- ${e.date} | ${e.title}`);
    console.log(`  ${e.url}`);
    console.log(`  dek: ${e.dek}`);
    console.log(`  art: ${e.art.pattern} ${e.art.colors.join(' / ')}`);
  }
  console.log('\nnext: npm run build');
}

main().catch((err) => fail(err?.stack || String(err)));
