import readline from 'node:readline';
import { BerryAeClient } from '../api.js';
import {
  maskApiKey,
  removeStoredApiKey,
  resolveAuth,
  saveStoredApiKey,
} from '../config.js';
import { CliError, EXIT_AUTH, EXIT_USAGE } from '../errors.js';
import { formatDateShort, formatTierLabel, printJson, StyleHelpers } from '../output.js';
import { withSpinner } from '../spinner.js';

export interface AuthCommandContext {
  baseUrl: string;
  json: boolean;
  noColor?: boolean;
  style: StyleHelpers;
}

async function readStdinAll(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
  }
  return Buffer.concat(chunks).toString('utf8');
}

async function promptMaskedKey(): Promise<string> {
  if (!process.stdin.isTTY) {
    throw new CliError(
      'Interactive prompt requires a TTY. Pass --key <key> or pipe via --key-stdin.',
      { exitCode: EXIT_USAGE, errorCode: 'NO_TTY' }
    );
  }

  return new Promise<string>((resolve, reject) => {
    const rl = readline.createInterface({
      input: process.stdin,
      output: process.stderr,
      terminal: true,
    });

    const originalWrite = (rl as any)._writeToOutput;
    let muted = false;
    (rl as any)._writeToOutput = function writeMasked(str: string) {
      if (muted) {
        if (str.includes('\n') || str.includes('\r')) {
          process.stderr.write('\n');
        }
        return;
      }
      if (typeof originalWrite === 'function') {
        originalWrite.call(this, str);
      }
    };

    process.stderr.write('Enter BerryAE API key (input hidden): ');
    muted = true;
    rl.question('', (answer) => {
      muted = false;
      rl.close();
      resolve(answer.trim());
    });
    rl.on('SIGINT', () => {
      muted = false;
      rl.close();
      reject(new CliError('Aborted.', { exitCode: EXIT_USAGE, errorCode: 'ABORTED' }));
    });
  });
}

export async function runAuthLogin(
  opts: {
    key?: string;
    keyStdin?: boolean;
    noVerify?: boolean;
  },
  ctx: AuthCommandContext
): Promise<void> {
  let rawKey = '';

  if (opts.key && opts.keyStdin) {
    throw new CliError('Use either --key or --key-stdin, not both.', {
      exitCode: EXIT_USAGE,
      errorCode: 'INVALID_ARGS',
    });
  }

  if (opts.key) {
    rawKey = opts.key.trim();
  } else if (opts.keyStdin) {
    rawKey = (await readStdinAll()).trim();
  } else {
    rawKey = await promptMaskedKey();
  }

  if (!rawKey) {
    throw new CliError('API key cannot be empty.', {
      exitCode: EXIT_USAGE,
      errorCode: 'MISSING_API_KEY',
    });
  }

  let verifiedMe: Awaited<ReturnType<BerryAeClient['getMe']>> | null = null;
  if (!opts.noVerify) {
    const client = new BerryAeClient(ctx.baseUrl, rawKey);
    verifiedMe = await withSpinner('Verifying API key...', () => client.getMe(), {
      suppress: ctx.json,
      noColor: ctx.noColor,
    });
  }

  const configPath = await saveStoredApiKey(rawKey);
  const masked = maskApiKey(rawKey);

  if (ctx.json) {
    printJson({
      ok: true,
      saved: true,
      config_path: configPath,
      key_masked: masked,
      verified: Boolean(verifiedMe),
      ...(verifiedMe
        ? {
            tier: verifiedMe.tier,
            is_active_pass: verifiedMe.is_active_pass,
            credits: verifiedMe.credits,
            expires_at: verifiedMe.expires_at,
          }
        : {}),
    });
    return;
  }

  process.stdout.write(`${ctx.style.green('✓')} Saved API key (${masked}) to ${configPath}\n`);
  if (verifiedMe) {
    process.stdout.write(
      `  Tier: ${ctx.style.bold(formatTierLabel(verifiedMe.tier))} · Credits remaining: ${ctx.style.cyan(
        `${verifiedMe.credits.remaining.toLocaleString('en-US')} / ${verifiedMe.credits.total.toLocaleString('en-US')}`
      )}${verifiedMe.expires_at ? ` · Valid until ${formatDateShort(verifiedMe.expires_at)}` : ''}\n`
    );
  }
}

export async function runAuthStatus(ctx: AuthCommandContext): Promise<void> {
  const auth = await resolveAuth();
  const masked = maskApiKey(auth.apiKey);

  let liveStatus: Awaited<ReturnType<BerryAeClient['getMe']>> | null = null;
  let verifyError: { error_code: string; message: string; status?: number } | null = null;

  if (auth.apiKey) {
    try {
      const client = new BerryAeClient(ctx.baseUrl, auth.apiKey);
      liveStatus = await withSpinner('Checking account...', () => client.getMe(), {
        suppress: ctx.json,
        noColor: ctx.noColor,
      });
    } catch (err: unknown) {
      if (err instanceof CliError) {
        verifyError = {
          error_code: err.errorCode,
          message: err.message,
          status: err.status,
        };
      } else {
        verifyError = {
          error_code: 'VERIFY_FAILED',
          message: err instanceof Error ? err.message : 'Unable to verify API key.',
        };
      }
    }
  }

  if (ctx.json) {
    printJson({
      ok: true,
      authenticated: Boolean(auth.apiKey && liveStatus),
      source: auth.source,
      key_masked: masked,
      config_path: auth.configPath,
      base_url: ctx.baseUrl,
      account: liveStatus,
      ...(verifyError ? { verify_error: verifyError } : {}),
    });
    return;
  }

  process.stdout.write(`Base URL:     ${ctx.baseUrl}\n`);
  process.stdout.write(`Auth Source:  ${auth.source}\n`);
  process.stdout.write(`API Key:      ${masked}\n`);
  process.stdout.write(`Config File:  ${auth.configPath}\n`);

  if (!auth.apiKey) {
    process.stdout.write(
      `\n${ctx.style.yellow('Not authenticated.')} Run \`berryae auth login\` or set BERRYAE_API_KEY.\n`
    );
    return;
  }

  if (verifyError) {
    process.stdout.write(
      `\n${ctx.style.red('Key check failed')} [${verifyError.error_code}]: ${verifyError.message}\n`
    );
    if (verifyError.status === 401) {
      throw new CliError(verifyError.message, {
        exitCode: EXIT_AUTH,
        errorCode: verifyError.error_code,
        status: 401,
      });
    }
    return;
  }

  if (liveStatus) {
    process.stdout.write(`Status:       ${ctx.style.green('Authenticated')}\n`);
    process.stdout.write(`Tier:         ${formatTierLabel(liveStatus.tier)}\n`);
    process.stdout.write(
      `Credits:      ${liveStatus.credits.remaining.toLocaleString('en-US')} / ${liveStatus.credits.total.toLocaleString('en-US')} remaining\n`
    );
    if (liveStatus.expires_at) {
      process.stdout.write(`Expires:      ${formatDateShort(liveStatus.expires_at)}\n`);
    }
  }
}

export async function runAuthLogout(ctx: AuthCommandContext): Promise<void> {
  const { removed, configPath } = await removeStoredApiKey();
  const envStillActive = Boolean(process.env.BERRYAE_API_KEY?.trim());

  if (ctx.json) {
    printJson({
      ok: true,
      removed,
      config_path: configPath,
      env_var_still_set: envStillActive,
    });
    return;
  }

  if (removed) {
    process.stdout.write(`${ctx.style.green('✓')} Removed stored API key from ${configPath}\n`);
  } else {
    process.stdout.write(`No stored API key found in ${configPath}.\n`);
  }

  if (envStillActive) {
    process.stdout.write(
      `${ctx.style.yellow('Note:')} BERRYAE_API_KEY is still set in your shell environment and will remain active until unset.\n`
    );
  }
}
