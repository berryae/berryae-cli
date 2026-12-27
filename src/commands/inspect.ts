import { BerryAeClient } from '../api.js';
import { CliError, EXIT_USAGE } from '../errors.js';
import { formatBytes, printJson, StyleHelpers } from '../output.js';
import { withSpinner } from '../spinner.js';

export async function runInspect(
  client: BerryAeClient,
  opts: {
    id?: string;
    sidecar: boolean;
    json: boolean;
    noColor?: boolean;
    style: StyleHelpers;
  }
): Promise<void> {
  const cleanId = opts.id?.trim();
  if (!cleanId) {
    throw new CliError('Missing clip identifier. Usage: berryae inspect <id> [--sidecar] [--json]', {
      exitCode: EXIT_USAGE,
      errorCode: 'MISSING_VIDEO_ID',
    });
  }

  const res = await withSpinner('Inspecting clip...', () => client.getVideoById(cleanId), {
    suppress: opts.json || opts.sidecar,
    noColor: opts.noColor,
  });

  if (opts.sidecar) {
    printJson(res.sidecar_metadata);
    return;
  }

  if (opts.json) {
    printJson(res);
    return;
  }

  const v = res.video;
  const s = opts.style;
  const cats = [v.category_1, v.category_2, v.category_3, v.category_4, v.category_5].filter(
    (c): c is string => Boolean(c)
  );

  process.stdout.write(`${s.bold(v.title || v.canonical_stem)}\n`);
  process.stdout.write(`ID:             ${v.id}\n`);
  if (v.short_id) {
    process.stdout.write(`Short ID:       ${v.short_id}\n`);
  }
  process.stdout.write(`Canonical Stem: ${v.canonical_stem}\n`);
  process.stdout.write(
    `Specs:          ${v.resolution || '—'} · ${v.aspect_ratio || '—'} · ${v.fps ?? '—'} fps · ${v.duration_sec ?? '—'}s · ${formatBytes(v.file_size_bytes)}\n`
  );
  process.stdout.write(`Free Tier:      ${v.is_free_tier ? 'yes' : 'no'}\n`);
  if (typeof v.is_downloaded === 'boolean') {
    process.stdout.write(`Downloaded:     ${v.is_downloaded ? 'yes (0-credit re-download)' : 'no'}\n`);
  }
  if (cats.length > 0) {
    process.stdout.write(`Categories:     ${cats.join(' > ')}\n`);
  }
  if (v.camera_movement) {
    process.stdout.write(`Camera:         ${v.camera_movement}\n`);
  }
  if (v.lighting_style) {
    process.stdout.write(`Lighting:       ${v.lighting_style}\n`);
  }
  if (v.preview_url) {
    process.stdout.write(`Preview URL:    ${v.preview_url}\n`);
  }
  if (v.ai_context_summary) {
    process.stdout.write(`\n${s.dim('AI Context Summary:')}\n${v.ai_context_summary}\n`);
  }
}
