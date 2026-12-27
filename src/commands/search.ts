import { BerryAeClient, SearchVideosParams } from '../api.js';
import { CliError, EXIT_USAGE } from '../errors.js';
import { printJson, renderTable, StyleHelpers, truncate } from '../output.js';
import { withSpinner } from '../spinner.js';

export interface SearchCommandOptions {
  query?: string;
  easy?: string;
  category?: string;
  resolution?: string;
  aspect?: string;
  free?: boolean;
  mode?: string;
  locale?: string;
  downloadStatus?: string;
  excludeDownloaded?: boolean;
  limit?: string;
  offset?: string;
  idsOnly?: boolean;
  json: boolean;
  noColor?: boolean;
  style: StyleHelpers;
}

const VALID_MODES = new Set(['hybrid', 'keyword']);
const VALID_LOCALES = new Set(['en', 'ar', 'tr', 'hi', 'zh', 'ru', 'es']);
const VALID_DL_STATUS = new Set(['all', 'not_downloaded', 'downloaded']);

export async function runSearch(
  client: BerryAeClient,
  opts: SearchCommandOptions
): Promise<void> {
  const params: SearchVideosParams = {};

  if (opts.query && opts.query.trim()) {
    params.q = opts.query.trim();
  }
  if (opts.easy) params.easy = opts.easy.trim();
  if (opts.category) params.category = opts.category.trim();
  if (opts.resolution) params.resolution = opts.resolution.trim();
  if (opts.aspect) params.aspectRatio = opts.aspect.trim();
  if (opts.free) params.freeOnly = true;

  if (opts.mode) {
    const cleanMode = opts.mode.trim().toLowerCase();
    if (!VALID_MODES.has(cleanMode)) {
      throw new CliError('Invalid --mode. Use "hybrid" or "keyword".', {
        exitCode: EXIT_USAGE,
        errorCode: 'INVALID_ARGS',
      });
    }
    params.searchMode = cleanMode as 'hybrid' | 'keyword';
  }

  if (opts.locale) {
    const cleanLocale = opts.locale.trim().toLowerCase();
    if (!VALID_LOCALES.has(cleanLocale)) {
      throw new CliError('Invalid --locale. Supported: en, ar, tr, hi, zh, ru, es.', {
        exitCode: EXIT_USAGE,
        errorCode: 'INVALID_ARGS',
      });
    }
    params.locale = cleanLocale;
  }

  if (opts.downloadStatus) {
    const cleanStatus = opts.downloadStatus.trim().toLowerCase();
    if (!VALID_DL_STATUS.has(cleanStatus)) {
      throw new CliError(
        'Invalid --download-status. Use "all", "not_downloaded", or "downloaded".',
        { exitCode: EXIT_USAGE, errorCode: 'INVALID_ARGS' }
      );
    }
    params.downloadStatus = cleanStatus as 'all' | 'not_downloaded' | 'downloaded';
  }

  if (opts.excludeDownloaded) {
    params.excludeDownloaded = true;
  }

  if (opts.limit !== undefined) {
    const n = Number(opts.limit);
    if (!Number.isInteger(n) || n < 1 || n > 100) {
      throw new CliError('Invalid --limit. Must be an integer between 1 and 100.', {
        exitCode: EXIT_USAGE,
        errorCode: 'INVALID_ARGS',
      });
    }
    params.limit = n;
  } else {
    params.limit = 20;
  }

  if (opts.offset !== undefined) {
    const n = Number(opts.offset);
    if (!Number.isInteger(n) || n < 0) {
      throw new CliError('Invalid --offset. Must be an integer >= 0.', {
        exitCode: EXIT_USAGE,
        errorCode: 'INVALID_ARGS',
      });
    }
    params.offset = n;
  }

  const res = await withSpinner('Searching BerryAE...', () => client.searchVideos(params), {
    suppress: opts.json || Boolean(opts.idsOnly),
    noColor: opts.noColor,
  });

  if (opts.idsOnly) {
    for (const v of res.videos) {
      process.stdout.write(`${v.id}\n`);
    }
    return;
  }

  if (opts.json) {
    printJson(res);
    return;
  }

  const modeNote = res.search_mode_used ? ` · mode: ${res.search_mode_used}` : '';
  process.stdout.write(
    `${opts.style.bold('Results')}: showing ${res.videos.length} of ${res.total.toLocaleString('en-US')} clips (offset ${res.offset}${modeNote})\n\n`
  );

  if (res.videos.length === 0) {
    process.stdout.write('No matching videos found.\n');
    return;
  }

  const rows = res.videos.map((v) => [
    v.id,
    v.resolution || '—',
    v.aspect_ratio || '—',
    v.is_free_tier ? 'yes' : 'no',
    typeof v.is_downloaded === 'boolean' ? (v.is_downloaded ? 'yes' : 'no') : '—',
    truncate(v.title || v.canonical_stem, 54),
  ]);

  process.stdout.write(
    renderTable(['ID', 'RES', 'ASPECT', 'FREE', 'DL', 'TITLE'], rows)
  );
}
