/**
 * Eval CLI：
 *   pnpm --filter @ayaka-music-pipe/server eval           # 离线：golden schema + 品味档案
 *   pnpm --filter @ayaka-music-pipe/server eval:live      # 真实插件 + provider
 *
 * 离线不联网；live 额外跑 search_music、季番发现与 VIP 替代。
 * 默认门禁：search top-10 hit ≥ 0.70，可播率 ≥ 0.60，替代源 ≥ 0.80。
 */
import fs from 'node:fs';
import path from 'node:path';
import type { MusicItem, SearchType } from '@ayaka-music-pipe/plugin-sdk';
import { loadConfig } from '../../../config/index.js';
import { PluginManager } from '../../plugin-host/index.js';
import { DirectSourceExecutor, SearchService } from '../../search/sources/service.js';
import { loadTasteDocs, parseTasteProfile } from '../taste/index.js';
import { createKnowledgeService, KnowledgeService } from '../knowledge/index.js';
import { createFindPlayableAlternativeTool } from '../tools/find-playable-alternative.js';
import { GOLDEN_CASES, type GoldenCase } from './golden.js';
import {
  evaluateThresholds,
  scoreAlternative,
  scoreSearch,
  scoreSeason,
  summarize,
  type CaseMetrics,
  type Thresholds,
} from './score.js';

interface CliOptions {
  live: boolean;
  json: boolean;
  noGate: boolean;
  filter?: string;
  thresholds: Thresholds;
}

function parseArgs(argv: string[]): CliOptions {
  const options: CliOptions = {
    live: false,
    json: false,
    noGate: false,
    thresholds: {},
  };
  for (const arg of argv) {
    if (arg === '--live') options.live = true;
    else if (arg === '--offline') options.live = false;
    else if (arg === '--json') options.json = true;
    else if (arg === '--no-gate') options.noGate = true;
    else if (arg.startsWith('--filter=')) options.filter = arg.slice('--filter='.length);
    else if (arg.startsWith('--min-search-hit-rate=')) options.thresholds.minSearchHitRate = Number(arg.split('=')[1]);
    else if (arg.startsWith('--min-playable-rate=')) options.thresholds.minPlayableRate = Number(arg.split('=')[1]);
    else if (arg.startsWith('--min-alternative-hit-rate=')) options.thresholds.minAlternativeHitRate = Number(arg.split('=')[1]);
  }
  if (options.live) {
    options.thresholds = {
      minSearchHitRate: 0.7,
      minPlayableRate: 0.6,
      minAlternativeHitRate: 0.8,
      ...options.thresholds,
    };
  }
  return options;
}

function selectedCases(all: GoldenCase[], filter?: string): GoldenCase[] {
  if (!filter) return all;
  return all.filter((item) => item.id.includes(filter) || item.category.includes(filter));
}

function printTable(results: CaseMetrics[]): void {
  const header = [
    'id', 'category', 'search', 'recall', 'playable', 'sources', 'alt', 'season', 'ms',
  ];
  const rows = results.map((result) => [
    result.id,
    result.category,
    result.skipped ? 'skip' : result.error ? 'ERR' : result.searchHit === undefined ? '-' : result.searchHit ? 'ok' : 'MISS',
    result.searchRecall === undefined ? '-' : result.searchRecall.toFixed(2),
    result.playableRate === undefined ? '-' : result.playableRate.toFixed(2),
    result.sourceCount === undefined ? '-' : String(result.sourceCount),
    result.alternativeHit === undefined ? '-' : result.alternativeHit ? 'ok' : 'MISS',
    result.seasonOk === undefined ? '-' : result.seasonOk ? 'ok' : 'MISS',
    String(result.latencyMs),
  ]);
  const widths = header.map((cell, index) => Math.max(cell.length, ...rows.map((row) => row[index]!.length)));
  const format = (row: string[]): string => row.map((cell, index) => cell.padEnd(widths[index]!)).join('  ');
  process.stdout.write(`${format(header)}\n`);
  process.stdout.write(`${format(widths.map((width) => '-'.repeat(width)))}\n`);
  for (const row of rows) process.stdout.write(`${format(row)}\n`);
}

async function runCase(
  item: GoldenCase,
  knowledge: KnowledgeService,
  searchService: SearchService | null,
  manager: PluginManager | null,
  vocaloidCoverOnly: boolean,
): Promise<CaseMetrics> {
  const startedAt = Date.now();
  const result: CaseMetrics = {
    id: item.id,
    category: item.category,
    latencyMs: 0,
  };
  try {
    if (item.season) {
      if (!manager) {
        result.skipped = true;
        return result;
      }
      const season = await knowledge.discoverSeason({
        ...(item.season.year ? { year: item.season.year } : {}),
        ...(item.season.season ? { season: item.season.season } : {}),
      });
      result.seasonOk = scoreSeason(season, item.season);
      if (season.errors.length > 0) result.error = season.errors.join('; ');
    } else if (item.alternative) {
      if (!searchService || !manager) {
        result.skipped = true;
        return result;
      }
      const tool = createFindPlayableAlternativeTool({
        searchAll: (query, page, type, platforms, options) =>
          searchService.search({
            query,
            page,
            type: type as SearchType,
            ...(platforms ? { platforms } : {}),
            ...(options ?? {}),
          }),
        vocaloidCoverOnly,
      });
      const output = (await tool.execute(
        {
          title: item.alternative.title,
          ...(item.alternative.artist ? { artist: item.alternative.artist } : {}),
          ...(item.alternative.preference ? { preference: item.alternative.preference } : {}),
          limit: 10,
        },
        { toolCallId: `eval-${item.id}` },
      )) as { candidates?: MusicItem[] };
      const candidates = output.candidates ?? [];
      result.alternativeHit = scoreAlternative(candidates, {
        ...(item.alternative.expectPlatforms ? { platforms: item.alternative.expectPlatforms } : {}),
        ...(item.alternative.minCandidates ? { minCandidates: item.alternative.minCandidates } : {}),
      });
      result.sourceCount = new Set(candidates.map((candidate) => candidate.platform)).size;
    } else if ((item.expectTitles?.length ?? 0) > 0 || (item.expectArtists?.length ?? 0) > 0) {
      if (!searchService) {
        result.skipped = true;
        return result;
      }
      const search = await searchService.search({
        query: item.searchQuery ?? item.query,
        page: 1,
        type: item.searchType ?? 'music',
        limit: 30,
        judge: false,
        includeTail: false,
      });
      const items = search.music;
      const score = scoreSearch(items, {
        ...(item.expectTitles ? { titles: item.expectTitles } : {}),
        ...(item.expectArtists ? { artists: item.expectArtists } : {}),
        topK: 10,
      });
      result.searchHit = score.hit;
      result.searchRecall = score.recall;
      result.playableRate = score.playableRate;
      result.sourceCount = score.platforms.length;
    }
    result.latencyMs = Date.now() - startedAt;
    return result;
  } catch (err) {
    result.error = err instanceof Error ? err.message : String(err);
    result.latencyMs = Date.now() - startedAt;
    return result;
  }
}

function verifyGoldenSchema(cases: GoldenCase[]): string[] {
  const errors: string[] = [];
  const ids = new Set<string>();
  for (const item of cases) {
    if (ids.has(item.id)) errors.push(`重复 id: ${item.id}`);
    ids.add(item.id);
  }
  return errors;
}

function checkTasteDocs(dirs: string[]): string[] {
  const { docs } = loadTasteDocs(dirs);
  const errors: string[] = [];
  if (!docs.profile.trim()) errors.push(`缺少 profile.md（${dirs.join(', ')}）`);
  if (!docs.artists.trim()) errors.push(`缺少 artists.md（${dirs.join(', ')}）`);
  return errors;
}

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2));
  const loaded = loadConfig();
  const config = loaded.config;
  const cases = selectedCases(GOLDEN_CASES, options.filter);
  const schemaErrors = verifyGoldenSchema(cases);
  const tasteErrors = checkTasteDocs(config.agent.taste.dirs);
  if (schemaErrors.length > 0 || tasteErrors.length > 0) {
    process.stderr.write(`Golden/品味档案校验失败：\n${[...schemaErrors, ...tasteErrors].join('\n')}\n`);
    process.exitCode = 1;
    return;
  }

  const profile = parseTasteProfile(
    loadTasteDocs(config.agent.taste.dirs).docs,
    {
      dirs: config.agent.taste.dirs,
      explorationRatio: config.agent.taste.explorationRatio,
      maxPerArtist: config.agent.taste.maxPerArtist,
    },
    { topArtists: [], recentTracks: [], liked: [], disliked: [], audio: { styles: [], moods: [], analyzed: 0, likedStyles: [] } },
  );
  process.stdout.write(
    `品味档案：${profile.favoriteArtists.length} 位喜欢/熟悉艺人；探索 ${Math.round(
      profile.explorationRatio * 100,
    )}%；排除 ${JSON.stringify(profile.exclusions)}\n`,
  );

  if (!options.live) {
    process.stdout.write(`离线校验通过：${cases.length} 个 golden case + 品味档案 Markdown。\n`);
    return;
  }

  const knowledge = createKnowledgeService(config);
  const manager = new PluginManager();
  await manager.load();
  const searchService = new SearchService(manager, new DirectSourceExecutor(manager), {
    deadlineMs: () => config.search.deadlineMs,
    maxShare: 0.6,
    defaultLimit: 30,
  });
  const pluginList = manager.list();
  if (pluginList.loadErrors.length > 0) {
    process.stderr.write(`插件加载告警：${JSON.stringify(pluginList.loadErrors)}\n`);
  }
  const loadedPlatforms = new Set(pluginList.plugins.map((plugin) => plugin.platform));
  process.stdout.write(`插件：${[...loadedPlatforms].join(', ') || '无'}\n`);

  const results: CaseMetrics[] = [];
  for (const item of cases) {
    const required = item.requiresPlatforms ?? item.alternative?.expectPlatforms ?? [];
    if (required.length > 0 && !required.some((platform) => loadedPlatforms.has(platform))) {
      results.push({
        id: item.id,
        category: item.category,
        skipped: true,
        latencyMs: 0,
      });
      continue;
    }
    results.push(await runCase(item, knowledge, searchService, manager, config.agent.preferences.vocaloidCoverOnly));
  }

  const metrics = summarize(results);
  if (options.json) {
    process.stdout.write(`${JSON.stringify({ metrics, results }, null, 2)}\n`);
  } else {
    printTable(results);
    process.stdout.write(
      `\nsearchHit=${metrics.searchHitRate ?? '-'} recall=${metrics.searchRecall?.toFixed(2) ?? '-'} ` +
        `playable=${metrics.playableRate?.toFixed(2) ?? '-'} alternative=${metrics.alternativeHitRate ?? '-'} ` +
        `avgLatency=${Math.round(metrics.avgLatencyMs)}ms\n`,
    );
  }

  const reportPath = path.join(config.app.dataDir, 'eval', 'last-run.json');
  fs.mkdirSync(path.dirname(reportPath), { recursive: true });
  fs.writeFileSync(reportPath, JSON.stringify({ metrics, results }, null, 2));

  if (!options.noGate) {
    const failures = evaluateThresholds(metrics, options.thresholds);
    if (failures.length > 0) {
      process.stderr.write(`\n门禁失败：\n${failures.join('\n')}\n`);
      process.exitCode = 1;
    }
  }
}

void main().catch((err) => {
  process.stderr.write(`${err instanceof Error ? err.stack ?? err.message : String(err)}\n`);
  process.exitCode = 1;
});
