import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { BerryAeClient, VideoItem } from '../api.js';
import { CliError, EXIT_AUTH, EXIT_ERROR, EXIT_QUOTA, EXIT_USAGE } from '../errors.js';
import { formatBytes, printJson, renderTable, StyleHelpers } from '../output.js';
import { createSpinner, withSpinner } from '../spinner.js';
import { CLI_USER_AGENT } from '../version.js';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type DownloadFormat = 'both' | 'mp4' | 'json';

export interface DownloadCommandOptions {
  ids: string[];
  format: string;
  outDir: string;
  concurrency: number;
  dryRun: boolean;
  skipExisting: boolean;
  overwrite: boolean;
  json: boolean;
  noColor?: boolean;
  style: StyleHelpers;
}

export interface DownloadResultEntry {
  input: string;
  video_id: string | null;
  canonical_stem: string | null;
  status: 'downloaded' | 'skipped' | 'failed';
  files: string[];
  reused_lease?: boolean;
  remaining_credits?: number;
  error_code?: string;
  message?: string;
  exit_code?: number;
}

async function readIdsFromStdin(): Promise<string[]> {
  if (process.stdin.isTTY) return [];
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
  }
  return Buffer.concat(chunks)
    .toString('utf8')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => Boolean(line) && !line.startsWith('#'));
}

export function sanitizeOutputStem(rawStem: string): string {
  const cleaned = rawStem.trim();
  if (
    !cleaned ||
    cleaned.includes('..') ||
    cleaned.includes('/') ||
    cleaned.includes('\\') ||
    cleaned.includes('\0')
  ) {
    throw new CliError(`Unsafe output filename stem rejected: ${rawStem}`, {
      exitCode: EXIT_ERROR,
      errorCode: 'UNSAFE_FILENAME',
    });
  }
  const base = path.basename(cleaned);
  if (base !== cleaned || base === '.' || base === '..') {
    throw new CliError(`Unsafe output filename stem rejected: ${rawStem}`, {
      exitCode: EXIT_ERROR,
      errorCode: 'UNSAFE_FILENAME',
    });
  }
  return base;
}

function resolveSafeOutputPath(outDirAbs: string, filename: string): string {
  const resolved = path.resolve(outDirAbs, filename);
  const expectedPrefix = outDirAbs.endsWith(path.sep) ? outDirAbs : `${outDirAbs}${path.sep}`;
  if (!resolved.startsWith(expectedPrefix)) {
    throw new CliError(`Refusing to write outside target directory: ${filename}`, {
      exitCode: EXIT_ERROR,
      errorCode: 'PATH_TRAVERSAL_BLOCKED',
    });
  }
  return resolved;
}

async function fileExists(filePath: string): Promise<boolean> {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

async function atomicWriteJson(filePath: string, data: unknown): Promise<void> {
  const partPath = `${filePath}.part`;
  try {
    await fs.writeFile(partPath, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
    await fs.rename(partPath, filePath);
  } catch (err) {
    try {
      await fs.unlink(partPath);
    } catch {
      // ignore cleanup error
    }
    throw err;
  }
}

async function atomicStreamToFile(url: string, destPath: string): Promise<void> {
  const partPath = `${destPath}.part`;
  try {
    const res = await fetch(url, {
      method: 'GET',
      headers: {
        'User-Agent': CLI_USER_AGENT,
      },
      signal: AbortSignal.timeout(120_000),
    });

    if (!res.ok || !res.body) {
      throw new CliError(`Failed to stream MP4 asset (HTTP ${res.status}).`, {
        exitCode: EXIT_ERROR,
        errorCode: 'MEDIA_DOWNLOAD_FAILED',
        status: res.status,
      });
    }

    const nodeReadable = Readable.fromWeb(res.body as any);
    const writeStream = fsSync.createWriteStream(partPath);
    await pipeline(nodeReadable, writeStream);
    await fs.rename(partPath, destPath);
  } catch (err) {
    try {
      await fs.unlink(partPath);
    } catch {
      // ignore cleanup error
    }
    throw err;
  }
}

async function resolveVideoMetadataBatch(
  client: BerryAeClient,
  inputs: string[]
): Promise<Map<string, VideoItem>> {
  const map = new Map<string, VideoItem>();
  const uuids = inputs.filter((id) => UUID_REGEX.test(id));
  const nonUuids = inputs.filter((id) => !UUID_REGEX.test(id));

  // Batch lookup UUIDs in chunks of 50 via GET /api/v1/videos?ids=...
  for (let i = 0; i < uuids.length; i += 50) {
    const chunk = uuids.slice(i, i + 50);
    const res = await client.searchVideos({ ids: chunk, limit: chunk.length });
    for (const v of res.videos) {
      map.set(v.id, v);
    }
  }

  // Resolve short_id or canonical_stem individually via GET /api/v1/videos/<id>
  for (const key of nonUuids) {
    try {
      const detail = await client.getVideoById(key);
      map.set(key, detail.video);
      map.set(detail.video.id, detail.video);
    } catch {
      // handled per-clip below
    }
  }

  return map;
}

export async function runDownload(
  client: BerryAeClient,
  opts: DownloadCommandOptions
): Promise<number> {
  const cleanFormat = opts.format.trim().toLowerCase();
  if (cleanFormat !== 'both' && cleanFormat !== 'mp4' && cleanFormat !== 'json') {
    throw new CliError('Invalid --format. Use "both", "mp4", or "json".', {
      exitCode: EXIT_USAGE,
      errorCode: 'INVALID_ARGS',
    });
  }
  const format: DownloadFormat = cleanFormat;

  if (!Number.isInteger(opts.concurrency) || opts.concurrency < 1 || opts.concurrency > 3) {
    throw new CliError('Invalid --concurrency. Must be an integer between 1 and 3.', {
      exitCode: EXIT_USAGE,
      errorCode: 'INVALID_ARGS',
    });
  }

  const stdinIds = await readIdsFromStdin();
  const seen = new Set<string>();
  const uniqueInputs: string[] = [];
  for (const raw of [...opts.ids, ...stdinIds]) {
    const trimmed = raw.trim();
    if (trimmed && !seen.has(trimmed)) {
      seen.add(trimmed);
      uniqueInputs.push(trimmed);
    }
  }

  if (uniqueInputs.length === 0) {
    throw new CliError(
      'No clip IDs provided. Pass one or more IDs as arguments or pipe newline-separated IDs via stdin.',
      { exitCode: EXIT_USAGE, errorCode: 'MISSING_VIDEO_ID' }
    );
  }

  const outDirAbs = path.resolve(opts.outDir);

  // --dry-run: Strictly read-only (ZERO POST /api/v1/download calls, ZERO credits spent)
  if (opts.dryRun) {
    const [metaMap, me] = await withSpinner(
      `Inspecting ${uniqueInputs.length} clip(s)...`,
      () =>
        Promise.all([
          resolveVideoMetadataBatch(client, uniqueInputs),
          client.apiKey
            ? client.getMe().catch(() => null)
            : Promise.resolve(null),
        ]),
      { suppress: opts.json, noColor: opts.noColor }
    );

    const items = uniqueInputs.map((input) => {
      const video = metaMap.get(input);
      if (!video) {
        return {
          input,
          found: false,
          video_id: null,
          canonical_stem: null,
          resolution: null,
          aspect_ratio: null,
          file_size_bytes: null,
          is_free_tier: false,
          is_downloaded: false,
          estimated_credits: 0,
          planned_files: [] as string[],
        };
      }
      const safeStem = sanitizeOutputStem(video.canonical_stem);
      const plannedFiles: string[] = [];
      if (format === 'mp4' || format === 'both') plannedFiles.push(`${safeStem}.mp4`);
      if (format === 'json' || format === 'both') plannedFiles.push(`${safeStem}.json`);
      const estCredits =
        format === 'json' || video.is_free_tier || video.is_downloaded === true ? 0 : 1;

      return {
        input,
        found: true,
        video_id: video.id,
        canonical_stem: safeStem,
        resolution: video.resolution ?? null,
        aspect_ratio: video.aspect_ratio ?? null,
        file_size_bytes: video.file_size_bytes ?? null,
        is_free_tier: video.is_free_tier,
        is_downloaded: Boolean(video.is_downloaded),
        estimated_credits: estCredits,
        planned_files: plannedFiles,
      };
    });

    const totalEstimatedCredits = items.reduce((sum, it) => sum + it.estimated_credits, 0);

    if (opts.json) {
      printJson({
        ok: true,
        dry_run: true,
        format,
        out_dir: outDirAbs,
        total_clips: items.length,
        estimated_credits: totalEstimatedCredits,
        ...(me ? { account_remaining_credits: me.credits.remaining, tier: me.tier } : {}),
        items,
      });
      return 0;
    }

    process.stdout.write(
      `${opts.style.bold('Dry-Run Preview')} (0 credits spent · format: ${format} · out: ${outDirAbs})\n`
    );
    if (me) {
      process.stdout.write(
        `Account credits remaining: ${me.credits.remaining.toLocaleString('en-US')} (${me.tier})\n`
      );
    }
    process.stdout.write(
      `Estimated credits for ${items.length} clip(s): ${opts.style.cyan(String(totalEstimatedCredits))}\n\n`
    );

    const rows = items.map((it) => [
      it.found ? it.canonical_stem || it.input : `${it.input} (NOT FOUND)`,
      it.resolution || '—',
      formatBytes(it.file_size_bytes),
      it.is_free_tier ? 'free' : it.is_downloaded ? 'unlocked' : 'paid',
      String(it.estimated_credits),
      it.planned_files.join(', ') || '—',
    ]);
    process.stdout.write(
      renderTable(['CLIP', 'RES', 'SIZE', 'STATUS', 'CREDITS', 'FILES'], rows)
    );
    return 0;
  }

  // Real download requires API key upfront
  if (!client.apiKey) {
    throw new CliError(
      'Missing API key. Run `berryae auth login` or set the BERRYAE_API_KEY environment variable.',
      { exitCode: EXIT_AUTH, errorCode: 'MISSING_API_KEY', status: 401 }
    );
  }

  await fs.mkdir(outDirAbs, { recursive: true });

  const spinner = createSpinner(
    `Preparing ${uniqueInputs.length} clip(s)...`,
    { suppress: opts.json, noColor: opts.noColor }
  );

  const results: DownloadResultEntry[] = new Array(uniqueInputs.length);

  try {
    // Pre-resolve metadata when --skip-existing is requested or non-UUIDs need stem/UUID mapping
    const preMeta =
      opts.skipExisting || uniqueInputs.some((id) => !UUID_REGEX.test(id))
        ? await resolveVideoMetadataBatch(client, uniqueInputs)
        : new Map<string, VideoItem>();

    let nextIndex = 0;
    let completedCount = 0;
    spinner.update(`Downloading clip 1/${uniqueInputs.length}...`);

    const processOne = async (idx: number): Promise<void> => {
      const input = uniqueInputs[idx]!;
      try {
        let videoId = input;
        let knownStem: string | null = preMeta.get(input)?.canonical_stem ?? null;

        if (!UUID_REGEX.test(input)) {
          const meta = preMeta.get(input);
          if (!meta) {
            const detail = await client.getVideoById(input);
            videoId = detail.video.id;
            knownStem = detail.video.canonical_stem;
          } else {
            videoId = meta.id;
          }
        }

        // Skip before calling POST /api/v1/download when --skip-existing is enabled and files exist
        if (opts.skipExisting && !opts.overwrite && knownStem) {
          const safeKnownStem = sanitizeOutputStem(knownStem);
          const mp4Target = resolveSafeOutputPath(outDirAbs, `${safeKnownStem}.mp4`);
          const jsonTarget = resolveSafeOutputPath(outDirAbs, `${safeKnownStem}.json`);
          const needMp4 = format === 'mp4' || format === 'both';
          const needJson = format === 'json' || format === 'both';
          const mp4Ready = !needMp4 || (await fileExists(mp4Target));
          const jsonReady = !needJson || (await fileExists(jsonTarget));

          if (mp4Ready && jsonReady) {
            const existingFiles: string[] = [];
            if (needMp4) existingFiles.push(mp4Target);
            if (needJson) existingFiles.push(jsonTarget);
            results[idx] = {
              input,
              video_id: videoId,
              canonical_stem: safeKnownStem,
              status: 'skipped',
              files: existingFiles,
            };
            return;
          }
        }

        // Just-in-time signing right before streaming so 60s R2 signed URLs never expire in queue
        const dl = await client.requestDownload(videoId, format);
        const safeStem = sanitizeOutputStem(dl.canonical_stem);
        const writtenFiles: string[] = [];

        if (format === 'mp4' || format === 'both') {
          if (!dl.mp4_url) {
            throw new CliError('API response did not include mp4_url.', {
              exitCode: EXIT_ERROR,
              errorCode: 'MISSING_MP4_URL',
            });
          }
          const mp4Path = resolveSafeOutputPath(outDirAbs, `${safeStem}.mp4`);
          if (opts.skipExisting && !opts.overwrite && (await fileExists(mp4Path))) {
            // already exists
          } else {
            await atomicStreamToFile(dl.mp4_url, mp4Path);
          }
          writtenFiles.push(mp4Path);
        }

        if (format === 'json' || format === 'both') {
          const jsonPath = resolveSafeOutputPath(outDirAbs, `${safeStem}.json`);
          if (opts.skipExisting && !opts.overwrite && (await fileExists(jsonPath))) {
            // already exists
          } else if (dl.sidecar_metadata) {
            // Write inline berryae.sidecar.v1 directly (zero extra HTTP call)
            await atomicWriteJson(jsonPath, dl.sidecar_metadata);
          } else if (dl.json_url) {
            const sidecarRes = await fetch(dl.json_url, {
              headers: { 'User-Agent': CLI_USER_AGENT },
              signal: AbortSignal.timeout(30_000),
            });
            if (!sidecarRes.ok) {
              throw new CliError(`Failed to fetch sidecar JSON (HTTP ${sidecarRes.status}).`, {
                exitCode: EXIT_ERROR,
                errorCode: 'SIDECAR_FETCH_FAILED',
                status: sidecarRes.status,
              });
            }
            const sidecarJson = await sidecarRes.json();
            await atomicWriteJson(jsonPath, sidecarJson);
          }
          writtenFiles.push(jsonPath);
        }

        results[idx] = {
          input,
          video_id: dl.video_id,
          canonical_stem: safeStem,
          status: 'downloaded',
          files: writtenFiles,
          reused_lease: dl.reused_lease,
          remaining_credits: dl.remaining_credits,
        };
      } catch (err: unknown) {
        const cliErr =
          err instanceof CliError
            ? err
            : new CliError(err instanceof Error ? err.message : 'Download failed', {
                exitCode: EXIT_ERROR,
                errorCode: 'DOWNLOAD_FAILED',
              });
        results[idx] = {
          input,
          video_id: UUID_REGEX.test(input) ? input : null,
          canonical_stem: null,
          status: 'failed',
          files: [],
          error_code: cliErr.errorCode,
          message: cliErr.message,
          exit_code: cliErr.exitCode,
        };
      } finally {
        completedCount += 1;
        if (completedCount < uniqueInputs.length) {
          spinner.update(`Downloading clip ${completedCount + 1}/${uniqueInputs.length}...`);
        }
      }
    };

    const workerCount = Math.min(opts.concurrency, uniqueInputs.length);
    const workers = Array.from({ length: workerCount }, async () => {
      while (true) {
        const idx = nextIndex++;
        if (idx >= uniqueInputs.length) break;
        await processOne(idx);
      }
    });
    await Promise.all(workers);
  } finally {
    spinner.stop();
  }

  const downloadedCount = results.filter((r) => r.status === 'downloaded').length;
  const skippedCount = results.filter((r) => r.status === 'skipped').length;
  const failedItems = results.filter((r) => r.status === 'failed');

  let exitCode = 0;
  if (failedItems.length > 0) {
    if (failedItems.some((f) => f.exit_code === EXIT_AUTH)) {
      exitCode = EXIT_AUTH;
    } else if (failedItems.some((f) => f.exit_code === EXIT_QUOTA)) {
      exitCode = EXIT_QUOTA;
    } else {
      exitCode = EXIT_ERROR;
    }
  }

  let latestRemainingCredits: number | undefined = undefined;
  for (const r of results) {
    if (typeof r.remaining_credits === 'number') {
      latestRemainingCredits = r.remaining_credits;
    }
  }

  if (opts.json) {
    printJson({
      ok: failedItems.length === 0,
      format,
      out_dir: outDirAbs,
      summary: {
        total: results.length,
        downloaded: downloadedCount,
        skipped: skippedCount,
        failed: failedItems.length,
      },
      ...(typeof latestRemainingCredits === 'number'
        ? { remaining_credits: latestRemainingCredits }
        : {}),
      results,
    });
    return exitCode;
  }

  for (const r of results) {
    if (r.status === 'downloaded') {
      const leaseNote = r.reused_lease ? ' (0-credit re-download)' : '';
      const remNote =
        typeof r.remaining_credits === 'number' ? ` · remaining: ${r.remaining_credits}` : '';
      process.stdout.write(
        `${opts.style.green('✓')} ${r.canonical_stem || r.input}${leaseNote}${remNote}\n`
      );
      for (const f of r.files) {
        process.stdout.write(`    -> ${f}\n`);
      }
    } else if (r.status === 'skipped') {
      process.stdout.write(`${opts.style.dim('↷')} ${r.canonical_stem || r.input} (skipped existing)\n`);
    } else {
      process.stderr.write(
        `${opts.style.red('✗')} ${r.input} [${r.error_code || 'ERROR'}]: ${r.message}\n`
      );
    }
  }

  process.stdout.write(
    `\nDone: ${downloadedCount} downloaded, ${skippedCount} skipped, ${failedItems.length} failed.\n`
  );

  return exitCode;
}
