import { BerryAeClient } from '../api.js';
import { formatDateShort, formatTierLabel, printJson, StyleHelpers } from '../output.js';
import { withSpinner } from '../spinner.js';

export async function runWhoami(
  client: BerryAeClient,
  opts: { json: boolean; noColor?: boolean; style: StyleHelpers }
): Promise<void> {
  const me = await withSpinner('Checking account...', () => client.getMe(), {
    suppress: opts.json,
    noColor: opts.noColor,
  });

  if (opts.json) {
    printJson(me);
    return;
  }

  const s = opts.style;
  process.stdout.write(`${s.bold('BerryAE Account & Quota')}\n`);
  process.stdout.write(`User ID:        ${me.user_id}\n`);
  process.stdout.write(`API Key Prefix: ${me.key_prefix}...\n`);
  process.stdout.write(
    `Tier:           ${s.cyan(formatTierLabel(me.tier))} ${
      me.is_active_pass ? s.green('(Active Pass)') : s.dim('(No Active Paid Pass)')
    }\n`
  );
  process.stdout.write(
    `Credits:        ${s.bold(me.credits.remaining.toLocaleString('en-US'))} remaining / ${me.credits.total.toLocaleString('en-US')} total (${me.credits.used.toLocaleString('en-US')} used)\n`
  );
  process.stdout.write(`Expires:        ${formatDateShort(me.expires_at)}\n`);
  process.stdout.write(
    `Fair Use (24h): ${me.fair_use.used_24h} / ${me.fair_use.limit_24h}${
      me.fair_use.is_throttled ? ` ${s.yellow('(QoS 1/3 throttle active)')}` : ''
    }\n`
  );
  process.stdout.write(
    `Fair Use (72h): ${me.fair_use.used_72h} / ${me.fair_use.limit_72h}\n`
  );
  process.stdout.write(
    `Free Tier:      ${me.free_downloads_used} downloaded · ${me.free_tier_pool_size} curated clips in pool\n`
  );
}
