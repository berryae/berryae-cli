import { BerryAeClient } from '../api.js';
import { printJson, renderTable, StyleHelpers } from '../output.js';
import { withSpinner } from '../spinner.js';

export async function runCategories(
  client: BerryAeClient,
  opts: {
    canonical: boolean;
    json: boolean;
    noColor?: boolean;
    style: StyleHelpers;
  }
): Promise<void> {
  const data = await withSpinner('Fetching categories...', () => client.getCategories(), {
    suppress: opts.json,
    noColor: opts.noColor,
  });

  if (opts.json) {
    printJson(data);
    return;
  }

  const resParts = Object.entries(data.resolutions)
    .map(([k, v]) => `${k}: ${v.toLocaleString('en-US')}`)
    .join(' · ');

  process.stdout.write(
    `${opts.style.bold('BerryAE Live Catalog')}: ${data.total_videos.toLocaleString('en-US')} clips · Free Tier: ${data.free_tier_count} clips${
      resParts ? ` (${resParts})` : ''
    }\n\n`
  );

  if (opts.canonical) {
    const rows = data.canonical_categories.map((c) => [
      c.slug,
      c.easy_category || '—',
      String(c.count),
      c.label,
    ]);
    process.stdout.write(
      renderTable(['CANONICAL SLUG', 'EASY CATEGORY', 'CLIPS', 'LABEL'], rows)
    );
    return;
  }

  const rows = data.easy_categories.map((c) => [
    c.slug,
    String(c.count),
    String(c.free_count ?? 0),
    c.label,
  ]);
  process.stdout.write(
    renderTable(['EASY SLUG', 'CLIPS', 'FREE', 'LABEL'], rows)
  );
}
