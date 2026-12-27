#!/usr/bin/env node

import { parseArgs } from 'node:util';
import { BerryAeClient } from './api.js';
import { resolveAuth, resolveBaseUrl } from './config.js';
import { CliError, emitCliError, EXIT_OK, EXIT_USAGE } from './errors.js';
import { createStyler } from './output.js';
import { CLI_VERSION } from './version.js';
import { runAuthLogin, runAuthLogout, runAuthStatus } from './commands/auth.js';
import { runWhoami } from './commands/whoami.js';
import { runCategories } from './commands/categories.js';
import { runSearch } from './commands/search.js';
import { runInspect } from './commands/inspect.js';
import { runDownload } from './commands/download.js';

const ROOT_HELP = `BerryAE CLI v${CLI_VERSION} — Commercial AI Stock Video & Twin .JSON Sidecar Pipeline

Usage:
  berryae <command> [options]

Commands:
  auth login [--key <key> | --key-stdin] [--no-verify]  Authenticate and store API key
  auth status                                           Show current auth & live account status
  auth logout                                           Remove stored API key
  whoami (aliases: quota, status)                       Inspect tier, credits, and fair-use quota
  categories [--canonical]                              List 30 Easy Categories (or 74 canonical slugs)
  search [query] [filters...]                           Search commercial AI videos (hybrid semantic + keyword)
  inspect <id> [--sidecar]                              Inspect a clip by UUID, short_id, or canonical_stem
  download [id...] [options]                            Download signed MP4 and/or berryae.sidecar.v1 JSON

Global Options:
  -h, --help            Show help
  -v, --version         Show CLI version
  --json                Output machine-readable JSON
  --base-url <url>      Override API base URL (default: https://berryae.com)
  --no-color            Disable ANSI colors

Exit Codes:
  0  Success
  1  General / network / runtime error
  2  Invalid CLI usage or arguments
  3  Authentication error (HTTP 401, missing/invalid key)
  4  Quota, entitlement, or fair-use limit error (HTTP 403 / 429)

Docs: https://berryae.com/docs
`;

const COMMAND_HELP: Record<string, string> = {
  auth: `Usage:
  berryae auth login [--key <key>] [--key-stdin] [--no-verify] [--json]
  berryae auth status [--json]
  berryae auth logout [--json]
`,
  whoami: `Usage:
  berryae whoami [--json]
  berryae quota [--json]
  berryae status [--json]
`,
  categories: `Usage:
  berryae categories [--canonical] [--json]

Options:
  --canonical    Show all 74 canonical category_1 slugs instead of the 30 Easy Categories
`,
  search: `Usage:
  berryae search [query] [options]

Options:
  --easy <slug>                Filter by one of the 30 Easy Category slugs
  --category <slug>            Filter by micro-taxonomy category_1..category_5 slug
  --resolution <res>           Filter by resolution (720p, 1080p, 1440p, 2k, 4k)
  --aspect <ratio>             Filter by aspect ratio (9:16, 16:9)
  --free                       Restrict to curated Free Tier sample clips
  --mode <hybrid|keyword>      Search mode (default: hybrid)
  --locale <code >             Locale hint (en, ar, tr, hi, zh, ru, es)
  --download-status <status>   Filter by download status (all, not_downloaded, downloaded)
  --exclude-downloaded         Exclude clips already downloaded by your account
  --limit <1-100>              Number of results (default: 20, max: 100)
  --offset <n>                 Pagination offset (default: 0)
  --ids-only                   Print one clip UUID per line (ideal for piping to download)
  --json                       Output raw API JSON response
`,
  inspect: `Usage:
  berryae inspect <id> [--sidecar] [--json]

Arguments:
  <id>        Clip UUID, short_id, or canonical_stem

Options:
  --sidecar   Output strictly the raw berryae.sidecar.v1 JSON metadata
  --json      Output full JSON response ({ ok, video, sidecar_metadata })
`,
  download: `Usage:
  berryae download [id...] [options]
  berryae search "gold liquid" --ids-only | berryae download --out ./clips

Options:
  --format <both|mp4|json>   Asset format to download (default: both)
  --out <dir>                Output directory (default: current working directory)
  --concurrency <1-3>        Parallel downloads (default: 2, max: 3)
  --dry-run                  Preview files & estimated credits without downloading
  --skip-existing            Skip clips whose output files already exist on disk
  --overwrite                Overwrite existing files on disk
  --json                     Emit structured JSON summary to stdout
`,
};

async function main(): Promise<number> {
  const argv = process.argv.slice(2);
  let jsonMode = argv.includes('--json');

  try {
    const parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      strict: true,
      options: {
        help: { type: 'boolean', short: 'h', default: false },
        version: { type: 'boolean', short: 'v', default: false },
        json: { type: 'boolean', default: false },
        'base-url': { type: 'string' },
        'no-color': { type: 'boolean', default: false },

        // auth
        key: { type: 'string' },
        'key-stdin': { type: 'boolean', default: false },
        'no-verify': { type: 'boolean', default: false },

        // categories
        canonical: { type: 'boolean', default: false },

        // search
        easy: { type: 'string' },
        category: { type: 'string' },
        resolution: { type: 'string' },
        aspect: { type: 'string' },
        free: { type: 'boolean', default: false },
        mode: { type: 'string' },
        locale: { type: 'string' },
        'download-status': { type: 'string' },
        'exclude-downloaded': { type: 'boolean', default: false },
        limit: { type: 'string' },
        offset: { type: 'string' },
        'ids-only': { type: 'boolean', default: false },

        // inspect
        sidecar: { type: 'boolean', default: false },

        // download
        format: { type: 'string', default: 'both' },
        out: { type: 'string', default: '.' },
        concurrency: { type: 'string', default: '2' },
        'dry-run': { type: 'boolean', default: false },
        'skip-existing': { type: 'boolean', default: false },
        overwrite: { type: 'boolean', default: false },
      },
    });

    const v = parsed.values;
    const pos = parsed.positionals;
    jsonMode = Boolean(v.json);

    if (v.version) {
      if (jsonMode) {
        process.stdout.write(`${JSON.stringify({ name: '@berryae/cli', version: CLI_VERSION })}\n`);
      } else {
        process.stdout.write(`${CLI_VERSION}\n`);
      }
      return EXIT_OK;
    }

    const cmd = pos[0]?.toLowerCase();

    if (!cmd || (v.help && !cmd)) {
      process.stdout.write(ROOT_HELP);
      return EXIT_OK;
    }

    if (v.help) {
      const helpKey = cmd === 'quota' || cmd === 'status' ? 'whoami' : cmd;
      process.stdout.write(COMMAND_HELP[helpKey] || ROOT_HELP);
      return EXIT_OK;
    }

    const noColor = Boolean(v['no-color']);
    const style = createStyler(noColor);
    const baseUrl = await resolveBaseUrl(v['base-url']);

    if (cmd === 'auth') {
      const sub = pos[1]?.toLowerCase();
      if (!sub || sub === 'help') {
        process.stdout.write(COMMAND_HELP.auth!);
        return EXIT_OK;
      }
      const authCtx = { baseUrl, json: jsonMode, noColor, style };
      if (sub === 'login') {
        await runAuthLogin(
          {
            key: v.key,
            keyStdin: Boolean(v['key-stdin']),
            noVerify: Boolean(v['no-verify']),
          },
          authCtx
        );
        return EXIT_OK;
      }
      if (sub === 'status') {
        await runAuthStatus(authCtx);
        return EXIT_OK;
      }
      if (sub === 'logout') {
        await runAuthLogout(authCtx);
        return EXIT_OK;
      }
      throw new CliError(`Unknown auth subcommand: ${sub}. Use login, status, or logout.`, {
        exitCode: EXIT_USAGE,
        errorCode: 'INVALID_SUBCOMMAND',
      });
    }

    const auth = await resolveAuth();
    const client = new BerryAeClient(baseUrl, auth.apiKey);

    if (cmd === 'whoami' || cmd === 'quota' || cmd === 'status') {
      await runWhoami(client, { json: jsonMode, noColor, style });
      return EXIT_OK;
    }

    if (cmd === 'categories') {
      await runCategories(client, {
        canonical: Boolean(v.canonical),
        json: jsonMode,
        noColor,
        style,
      });
      return EXIT_OK;
    }

    if (cmd === 'search') {
      const query = pos.slice(1).join(' ').trim();
      await runSearch(client, {
        query: query || undefined,
        easy: v.easy,
        category: v.category,
        resolution: v.resolution,
        aspect: v.aspect,
        free: Boolean(v.free),
        mode: v.mode,
        locale: v.locale,
        downloadStatus: v['download-status'],
        excludeDownloaded: Boolean(v['exclude-downloaded']),
        limit: v.limit,
        offset: v.offset,
        idsOnly: Boolean(v['ids-only']),
        json: jsonMode,
        noColor,
        style,
      });
      return EXIT_OK;
    }

    if (cmd === 'inspect') {
      await runInspect(client, {
        id: pos[1],
        sidecar: Boolean(v.sidecar),
        json: jsonMode,
        noColor,
        style,
      });
      return EXIT_OK;
    }

    if (cmd === 'download') {
      const concurrencyNum = Number(v.concurrency);
      return await runDownload(client, {
        ids: pos.slice(1),
        format: v.format,
        outDir: v.out,
        concurrency: concurrencyNum,
        dryRun: Boolean(v['dry-run']),
        skipExisting: Boolean(v['skip-existing']),
        overwrite: Boolean(v.overwrite),
        json: jsonMode,
        noColor,
        style,
      });
    }

    throw new CliError(`Unknown command: ${cmd}. Run \`berryae --help\` for usage.`, {
      exitCode: EXIT_USAGE,
      errorCode: 'UNKNOWN_COMMAND',
    });
  } catch (err: unknown) {
    if (err instanceof TypeError && (err as any)?.code?.startsWith('ERR_PARSE_ARGS_')) {
      return emitCliError(
        new CliError(err.message, {
          exitCode: EXIT_USAGE,
          errorCode: 'INVALID_ARGS',
        }),
        jsonMode
      );
    }
    return emitCliError(err, jsonMode);
  }
}

main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((err) => {
    process.exitCode = emitCliError(err, process.argv.includes('--json'));
  });
