import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { CliError, EXIT_USAGE } from './errors.js';
import { DEFAULT_BASE_URL } from './version.js';

export type ApiKeySource = 'env' | 'config' | 'none';

export interface StoredConfig {
  api_key?: string;
  base_url?: string;
}

export interface ResolvedAuth {
  apiKey: string | null;
  source: ApiKeySource;
  configPath: string;
}

export function getConfigDir(): string {
  const envHome = process.env.HOME?.trim();
  const baseHome = envHome || os.homedir();
  return path.join(baseHome, '.berryae');
}

export function getConfigPath(): string {
  return path.join(getConfigDir(), 'config.json');
}

export function maskApiKey(rawKey: string | null | undefined): string {
  if (!rawKey) return '(none)';
  const key = rawKey.trim();
  if (key.length <= 8) return '****';
  const last4 = key.slice(-4);
  if (key.startsWith('berryae_live_')) {
    const prefix = key.slice(0, Math.min(18, key.length - 4));
    return `${prefix}...${last4}`;
  }
  const prefix = key.slice(0, Math.min(8, key.length - 4));
  return `${prefix}...${last4}`;
}

export function normalizeAndValidateBaseUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    throw new CliError('Base URL cannot be empty.', {
      exitCode: EXIT_USAGE,
      errorCode: 'INVALID_BASE_URL',
    });
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new CliError(`Invalid base URL: ${trimmed}`, {
      exitCode: EXIT_USAGE,
      errorCode: 'INVALID_BASE_URL',
    });
  }

  const host = parsed.hostname.toLowerCase();
  const isLocal = host === 'localhost' || host === '127.0.0.1' || host === '::1';
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && isLocal)) {
    throw new CliError(
      'Refusing insecure non-HTTPS base URL (http:// is allowed only for localhost or 127.0.0.1).',
      {
        exitCode: EXIT_USAGE,
        errorCode: 'INSECURE_BASE_URL',
      }
    );
  }

  return `${parsed.origin}${parsed.pathname}`.replace(/\/+$/, '');
}

export async function readStoredConfig(): Promise<StoredConfig> {
  const configPath = getConfigPath();
  try {
    const raw = await fs.readFile(configPath, 'utf8');
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {};
    }
    const obj = parsed as Record<string, unknown>;
    return {
      api_key: typeof obj.api_key === 'string' && obj.api_key.trim() ? obj.api_key.trim() : undefined,
      base_url:
        typeof obj.base_url === 'string' && obj.base_url.trim() ? obj.base_url.trim() : undefined,
    };
  } catch {
    return {};
  }
}

export async function resolveBaseUrl(flagBaseUrl?: string): Promise<string> {
  if (flagBaseUrl && flagBaseUrl.trim()) {
    return normalizeAndValidateBaseUrl(flagBaseUrl);
  }
  if (process.env.BERRYAE_API_URL && process.env.BERRYAE_API_URL.trim()) {
    return normalizeAndValidateBaseUrl(process.env.BERRYAE_API_URL);
  }
  const stored = await readStoredConfig();
  if (stored.base_url) {
    return normalizeAndValidateBaseUrl(stored.base_url);
  }
  return DEFAULT_BASE_URL;
}

export async function resolveAuth(): Promise<ResolvedAuth> {
  const configPath = getConfigPath();
  const envKey = process.env.BERRYAE_API_KEY?.trim();
  if (envKey) {
    return { apiKey: envKey, source: 'env', configPath };
  }

  const stored = await readStoredConfig();
  if (stored.api_key) {
    return { apiKey: stored.api_key, source: 'config', configPath };
  }

  return { apiKey: null, source: 'none', configPath };
}

export async function saveStoredApiKey(apiKey: string): Promise<string> {
  const cleanKey = apiKey.trim();
  if (!cleanKey) {
    throw new CliError('API key cannot be empty.', {
      exitCode: EXIT_USAGE,
      errorCode: 'INVALID_API_KEY',
    });
  }

  const dir = getConfigDir();
  const configPath = getConfigPath();
  const existing = await readStoredConfig();

  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  try {
    await fs.chmod(dir, 0o700);
  } catch {
    // Best-effort on Windows / restricted filesystems
  }

  const next: StoredConfig = {
    ...existing,
    api_key: cleanKey,
  };

  await fs.writeFile(configPath, `${JSON.stringify(next, null, 2)}\n`, {
    encoding: 'utf8',
    mode: 0o600,
  });

  try {
    await fs.chmod(configPath, 0o600);
  } catch {
    // Best-effort on Windows / restricted filesystems
  }

  return configPath;
}

export async function removeStoredApiKey(): Promise<{ removed: boolean; configPath: string }> {
  const configPath = getConfigPath();
  const existing = await readStoredConfig();

  if (!existing.api_key) {
    return { removed: false, configPath };
  }

  const remaining: StoredConfig = { ...existing };
  delete remaining.api_key;

  if (Object.keys(remaining).length === 0) {
    try {
      await fs.unlink(configPath);
    } catch {
      // ignore missing file
    }
  } else {
    await fs.writeFile(configPath, `${JSON.stringify(remaining, null, 2)}\n`, {
      encoding: 'utf8',
      mode: 0o600,
    });
    try {
      await fs.chmod(configPath, 0o600);
    } catch {
      // ignore on Windows
    }
  }

  return { removed: true, configPath };
}
