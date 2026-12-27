export interface StyleHelpers {
  bold: (s: string) => string;
  dim: (s: string) => string;
  cyan: (s: string) => string;
  green: (s: string) => string;
  yellow: (s: string) => string;
  red: (s: string) => string;
}

export function createStyler(noColor: boolean): StyleHelpers {
  const enabled =
    !noColor &&
    !process.env.NO_COLOR &&
    Boolean(process.stdout.isTTY);

  const wrap = (code: string) => (s: string) => (enabled ? `\x1b[${code}m${s}\x1b[0m` : s);

  return {
    bold: wrap('1'),
    dim: wrap('2'),
    cyan: wrap('36'),
    green: wrap('32'),
    yellow: wrap('33'),
    red: wrap('31'),
  };
}

export function printJson(value: unknown): void {
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}

export function truncate(str: string, maxLen: number): string {
  if (str.length <= maxLen) return str;
  if (maxLen <= 1) return str.slice(0, maxLen);
  return `${str.slice(0, maxLen - 1)}…`;
}

export function formatBytes(bytes: number | null | undefined): string {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes <= 0) return '—';
  const mb = bytes / (1024 * 1024);
  if (mb >= 1) return `${mb.toFixed(1)} MB`;
  const kb = bytes / 1024;
  return `${kb.toFixed(0)} KB`;
}

export function formatDateShort(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toISOString().slice(0, 10);
}

export function formatTierLabel(tier: string): string {
  switch (tier) {
    case 'tier_1':
      return 'Starter Annual (tier_1)';
    case 'tier_2':
      return 'Pro Annual (tier_2)';
    case 'tier_3':
      return 'Ultra Annual (tier_3)';
    case 'free':
      return 'Free Tier';
    default:
      return tier;
  }
}

export function renderTable(headers: string[], rows: string[][]): string {
  const widths = headers.map((h, i) => {
    let max = h.length;
    for (const r of rows) {
      const cell = r[i] ?? '';
      if (cell.length > max) max = cell.length;
    }
    return max;
  });

  const formatRow = (cells: string[]) =>
    cells.map((c, i) => (c ?? '').padEnd(widths[i] ?? 0)).join('  ').trimEnd();

  const lines: string[] = [
    formatRow(headers),
    widths.map((w) => '-'.repeat(w)).join('  '),
    ...rows.map(formatRow),
  ];

  return `${lines.join('\n')}\n`;
}
