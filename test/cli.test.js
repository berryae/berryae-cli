import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';

const CLI_BIN = path.resolve(process.cwd(), 'dist', 'cli.js');

const UUID_1 = '11111111-1111-4111-8111-111111111111';
const UUID_2 = '22222222-2222-4222-8222-222222222222';
const UUID_EVIL = '33333333-3333-4333-8333-333333333333';
const UUID_QUOTA = '44444444-4444-4444-8444-444444444444';
const UUID_RATELIMIT = '55555555-5555-4555-8555-555555555555';

const VALID_KEY_ENV = 'berryae_live_envkey_1234567890abcdef';
const VALID_KEY_CFG = 'berryae_live_cfgkey_abcdef1234567890';

function runCli(args, { env = {}, stdin = null } = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [CLI_BIN, ...args], {
      env: {
        PATH: process.env.PATH || '',
        ...env,
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => {
      stdout += d.toString('utf8');
    });
    child.stderr.on('data', (d) => {
      stderr += d.toString('utf8');
    });

    if (stdin !== null) {
      child.stdin.write(stdin);
    }
    child.stdin.end();

    child.on('close', (code) => {
      resolve({ code, stdout, stderr });
    });
  });
}

describe('@berryae/cli integration suite', () => {
  let server;
  let baseUrl;
  let tmpRoot;
  let downloadPostCalls = 0;
  let lastAuthHeader = null;

  const mockVideos = {
    [UUID_1]: {
      id: UUID_1,
      short_id: 'clip_001',
      original_filename: 'marble_gold_001.mp4',
      canonical_stem: 'marble_gold_001',
      title: 'Luxury Marble Gold Liquid',
      is_free_tier: false,
      is_downloaded: false,
      preview_url: 'https://cdn.berryae.com/previews/marble_gold_001.mp4',
      created_at: '2026-12-20T00:00:00.000Z',
      resolution: '1080p',
      aspect_ratio: '9:16',
      fps: 30,
      duration_sec: 6,
      file_size_bytes: 5242880,
      category_1: 'carrara-marble-pedestal',
      ai_context_summary: 'Dark gold liquid flowing over marble pedestal.',
    },
    [UUID_2]: {
      id: UUID_2,
      short_id: 'clip_002',
      original_filename: 'free_sample_002.mp4',
      canonical_stem: 'free_sample_002',
      title: 'Botanical Oil Drop Macro',
      is_free_tier: true,
      is_downloaded: true,
      preview_url: 'https://cdn.berryae.com/previews/free_sample_002.mp4',
      created_at: '2026-12-21T00:00:00.000Z',
      resolution: '720p',
      aspect_ratio: '9:16',
      fps: 30,
      duration_sec: 5,
      file_size_bytes: 2097152,
      category_1: 'cold-pressed-botanical-oil',
      ai_context_summary: 'Macro oil droplet falling into golden bowl.',
    },
  };

  before(async () => {
    tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'berryae-cli-test-'));

    server = http.createServer(async (req, res) => {
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      const auth = req.headers.authorization || '';
      lastAuthHeader = auth || null;

      const sendJson = (status, obj) => {
        res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify(obj));
      };

      const isValidKey =
        auth === `Bearer ${VALID_KEY_ENV}` || auth === `Bearer ${VALID_KEY_CFG}`;
      const keyPrefix = auth.startsWith('Bearer ') ? auth.slice(7, 25) : '';

      if (req.method === 'GET' && url.pathname === '/api/v1/me') {
        if (!auth) {
          return sendJson(401, {
            ok: false,
            error_code: 'MISSING_API_KEY',
            message: 'Missing API key.',
          });
        }
        if (!isValidKey) {
          return sendJson(401, {
            ok: false,
            error_code: 'INVALID_API_KEY',
            message: 'API key is invalid or revoked.',
          });
        }
        return sendJson(200, {
          ok: true,
          user_id: '99999999-9999-4999-8999-999999999999',
          key_prefix: keyPrefix,
          tier: auth.includes('envkey') ? 'tier_3' : 'tier_2',
          is_active_pass: true,
          credits: { total: 3000, used: 12, remaining: 2988 },
          expires_at: '2027-12-25T00:00:00.000Z',
          fair_use: {
            used_24h: 2,
            limit_24h: 300,
            used_72h: 5,
            limit_72h: 650,
            is_throttled: false,
          },
          free_downloads_used: 1,
          free_tier_pool_size: 39,
        });
      }

      if (req.method === 'GET' && url.pathname === '/api/v1/categories') {
        return sendJson(200, {
          ok: true,
          total_videos: 6141,
          free_tier_count: 39,
          easy_categories: [
            {
              slug: 'marble-pedestals',
              label: 'Marble & Stone Pedestals',
              count: 688,
              free_count: 5,
              category_1_slugs: ['carrara-marble-pedestal', 'submerged-obsidian-basin'],
            },
          ],
          canonical_categories: [
            {
              slug: 'carrara-marble-pedestal',
              label: 'Carrara Marble Pedestal',
              count: 500,
              easy_category: 'marble-pedestals',
            },
          ],
          resolutions: { '720p': 3301, '1080p': 2837, '4k': 3 },
          aspect_ratios: { '9:16': 5000, '16:9': 1141 },
        });
      }

      if (req.method === 'GET' && url.pathname === '/api/v1/videos') {
        const easy = url.searchParams.get('easy');
        if (easy === 'nonexistent-slug') {
          return sendJson(400, {
            ok: false,
            error_code: 'INVALID_EASY_CATEGORY',
            message: 'Unknown easy category slug.',
          });
        }
        const idsParam = url.searchParams.get('ids');
        let list = Object.values(mockVideos);
        if (idsParam) {
          const wanted = new Set(idsParam.split(','));
          list = list.filter((v) => wanted.has(v.id));
        }
        return sendJson(200, {
          ok: true,
          total: list.length,
          limit: Number(url.searchParams.get('limit') || '50'),
          offset: Number(url.searchParams.get('offset') || '0'),
          search_mode_used: url.searchParams.get('q') ? 'hybrid' : 'keyword',
          videos: list,
        });
      }

      if (req.method === 'GET' && url.pathname.startsWith('/api/v1/videos/')) {
        const lookup = decodeURIComponent(url.pathname.slice('/api/v1/videos/'.length));
        const found = Object.values(mockVideos).find(
          (v) => v.id === lookup || v.short_id === lookup || v.canonical_stem === lookup
        );
        if (!found) {
          return sendJson(404, {
            ok: false,
            error_code: 'VIDEO_NOT_FOUND',
            message: 'Video not found.',
          });
        }
        return sendJson(200, {
          ok: true,
          video: found,
          sidecar_metadata: {
            schema_version: 'berryae.sidecar.v1',
            provider: 'BerryAE',
            url: 'https://berryae.com',
            original_filename: found.original_filename,
            canonical_stem: found.canonical_stem,
            title: found.title,
            description: found.title,
            technical: { resolution: found.resolution, aspect_ratio: found.aspect_ratio },
            taxonomy: { category_1: found.category_1, categories: [found.category_1], keywords: [] },
            cinematography: { camera_movement: 'Slow Push In', lighting_style: 'Moody' },
            ai_context_summary: found.ai_context_summary,
          },
        });
      }

      if (req.method === 'POST' && url.pathname === '/api/v1/download') {
        downloadPostCalls += 1;
        if (!isValidKey) {
          return sendJson(401, {
            ok: false,
            error_code: 'INVALID_API_KEY',
            message: 'Invalid API key.',
          });
        }
        const chunks = [];
        for await (const ch of req) chunks.push(ch);
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        const vid = body.video_id;

        if (vid === UUID_QUOTA) {
          return sendJson(403, {
            ok: false,
            error_code: 'ANNUAL_CREDITS_EXHAUSTED',
            message: 'Annual credits exhausted.',
          });
        }
        if (vid === UUID_RATELIMIT) {
          return sendJson(429, {
            ok: false,
            error_code: 'DAILY_QUOTA_EXCEEDED',
            message: 'Daily fair-use quota reached.',
          });
        }
        if (vid === UUID_EVIL) {
          return sendJson(200, {
            ok: true,
            video_id: UUID_EVIL,
            canonical_stem: '../../outside_escape',
            format: body.format || 'both',
            reused_lease: false,
            expires_in_seconds: 60,
            mp4_url: `${baseUrl}/media/evil.mp4`,
            sidecar_metadata: { schema_version: 'berryae.sidecar.v1' },
          });
        }

        const item = mockVideos[vid];
        if (!item) {
          return sendJson(404, {
            ok: false,
            error_code: 'VIDEO_NOT_FOUND',
            message: 'Video not found.',
          });
        }

        return sendJson(200, {
          ok: true,
          video_id: item.id,
          canonical_stem: item.canonical_stem,
          format: body.format || 'both',
          reused_lease: Boolean(item.is_downloaded),
          expires_in_seconds: 60,
          mp4_url: `${baseUrl}/media/${item.canonical_stem}.mp4`,
          json_url: `${baseUrl}/api/v1/sidecar?id=${item.id}`,
          sidecar_metadata: {
            schema_version: 'berryae.sidecar.v1',
            provider: 'BerryAE',
            canonical_stem: item.canonical_stem,
            title: item.title,
            ai_context_summary: item.ai_context_summary,
          },
          remaining_credits: 2987,
        });
      }

      if (req.method === 'GET' && url.pathname.startsWith('/media/')) {
        res.writeHead(200, { 'Content-Type': 'video/mp4' });
        res.end(Buffer.from('FAKE_MP4_BINARY_STREAM_DATA'));
        return;
      }

      sendJson(404, { ok: false, error_code: 'NOT_FOUND', message: 'Route not found' });
    });

    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  after(async () => {
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
    if (tmpRoot) {
      await fs.rm(tmpRoot, { recursive: true, force: true });
    }
  });

  test('auth login (--key-stdin), 0600 permissions, env priority over config, and logout', async () => {
    const homeDir = path.join(tmpRoot, 'home1');
    await fs.mkdir(homeDir, { recursive: true });

    // 1. Login via --key-stdin verifies live via /api/v1/me and writes 0600 config
    const loginRes = await runCli(
      ['auth', 'login', '--key-stdin', '--base-url', baseUrl, '--json'],
      { env: { HOME: homeDir }, stdin: `${VALID_KEY_CFG}\n` }
    );
    assert.equal(loginRes.code, 0, loginRes.stderr);
    const loginJson = JSON.parse(loginRes.stdout);
    assert.equal(loginJson.ok, true);
    assert.equal(loginJson.tier, 'tier_2');
    assert.ok(!loginRes.stdout.includes(VALID_KEY_CFG), 'must never echo raw API key');

    const cfgPath = path.join(homeDir, '.berryae', 'config.json');
    const fileMode = (await fs.stat(cfgPath)).mode & 0o777;
    assert.equal(fileMode, 0o600);

    // 2. BERRYAE_API_KEY env overrides config.json
    const whoEnv = await runCli(['whoami', '--base-url', baseUrl, '--json'], {
      env: { HOME: homeDir, BERRYAE_API_KEY: VALID_KEY_ENV },
    });
    assert.equal(whoEnv.code, 0, whoEnv.stderr);
    const whoEnvJson = JSON.parse(whoEnv.stdout);
    assert.equal(whoEnvJson.tier, 'tier_3');
    assert.equal(lastAuthHeader, `Bearer ${VALID_KEY_ENV}`);

    // 3. auth status without env uses config file
    const statusCfg = await runCli(['auth', 'status', '--base-url', baseUrl, '--json'], {
      env: { HOME: homeDir },
    });
    assert.equal(statusCfg.code, 0);
    assert.equal(JSON.parse(statusCfg.stdout).source, 'config');

    // 4. auth logout removes stored key
    const logoutRes = await runCli(['auth', 'logout', '--json'], {
      env: { HOME: homeDir },
    });
    assert.equal(logoutRes.code, 0);
    assert.equal(JSON.parse(logoutRes.stdout).removed, true);
  });

  test('categories, search (--easy, --ids-only, --json), and inspect (--sidecar)', async () => {
    const homeDir = path.join(tmpRoot, 'home2');
    await fs.mkdir(homeDir, { recursive: true });

    const catRes = await runCli(['categories', '--base-url', baseUrl, '--json'], {
      env: { HOME: homeDir },
    });
    assert.equal(catRes.code, 0);
    assert.equal(JSON.parse(catRes.stdout).total_videos, 6141);

    const searchIds = await runCli(
      ['search', 'gold', '--easy', 'marble-pedestals', '--ids-only', '--base-url', baseUrl],
      { env: { HOME: homeDir } }
    );
    assert.equal(searchIds.code, 0);
    const lines = searchIds.stdout.trim().split('\n');
    assert.deepEqual(lines, [UUID_1, UUID_2]);

    const inspectSidecar = await runCli(
      ['inspect', 'clip_001', '--sidecar', '--base-url', baseUrl],
      { env: { HOME: homeDir } }
    );
    assert.equal(inspectSidecar.code, 0);
    const sidecar = JSON.parse(inspectSidecar.stdout);
    assert.equal(sidecar.schema_version, 'berryae.sidecar.v1');
    assert.equal(sidecar.canonical_stem, 'marble_gold_001');
  });

  test('download: --dry-run (0 POST calls), atomic .mp4 + inline .json, piped stdin, --skip-existing, and path traversal block', async () => {
    const homeDir = path.join(tmpRoot, 'home3');
    const outDir = path.join(tmpRoot, 'downloads');
    await fs.mkdir(homeDir, { recursive: true });

    // 1. --dry-run MUST NOT call POST /api/v1/download
    const beforeCalls = downloadPostCalls;
    const dryRes = await runCli(
      ['download', UUID_1, 'clip_002', '--dry-run', '--out', outDir, '--base-url', baseUrl, '--json'],
      { env: { HOME: homeDir, BERRYAE_API_KEY: VALID_KEY_ENV } }
    );
    assert.equal(dryRes.code, 0, dryRes.stderr);
    assert.equal(downloadPostCalls, beforeCalls, '--dry-run must make ZERO POST /api/v1/download calls');
    const dryJson = JSON.parse(dryRes.stdout);
    assert.equal(dryJson.dry_run, true);
    assert.equal(dryJson.estimated_credits, 1); // UUID_1 = 1 credit, clip_002 (free/downloaded) = 0

    // 2. Piped stdin download with duplicate IDs -> deduplicated, writes .mp4 + .json, zero .part left
    const pipeRes = await runCli(
      ['download', '--out', outDir, '--concurrency', '2', '--base-url', baseUrl, '--json'],
      {
        env: { HOME: homeDir, BERRYAE_API_KEY: VALID_KEY_ENV },
        stdin: `${UUID_1}\nclip_002\n${UUID_1}\n`,
      }
    );
    assert.equal(pipeRes.code, 0, pipeRes.stderr);
    const pipeJson = JSON.parse(pipeRes.stdout);
    assert.equal(pipeJson.summary.downloaded, 2);
    assert.equal(pipeJson.summary.failed, 0);

    const files = (await fs.readdir(outDir)).sort();
    assert.deepEqual(files, [
      'free_sample_002.json',
      'free_sample_002.mp4',
      'marble_gold_001.json',
      'marble_gold_001.mp4',
    ]);
    const writtenSidecar = JSON.parse(
      await fs.readFile(path.join(outDir, 'marble_gold_001.json'), 'utf8')
    );
    assert.equal(writtenSidecar.schema_version, 'berryae.sidecar.v1');

    // 3. --skip-existing skips without calling POST /api/v1/download
    const callsBeforeSkip = downloadPostCalls;
    const skipRes = await runCli(
      ['download', UUID_1, '--out', outDir, '--skip-existing', '--base-url', baseUrl, '--json'],
      { env: { HOME: homeDir, BERRYAE_API_KEY: VALID_KEY_ENV } }
    );
    assert.equal(skipRes.code, 0);
    assert.equal(downloadPostCalls, callsBeforeSkip);
    assert.equal(JSON.parse(skipRes.stdout).summary.skipped, 1);

    // 4. Path traversal stem rejected cleanly
    const evilRes = await runCli(
      ['download', UUID_EVIL, '--out', outDir, '--base-url', baseUrl, '--json'],
      { env: { HOME: homeDir, BERRYAE_API_KEY: VALID_KEY_ENV } }
    );
    assert.equal(evilRes.code, 1);
    const evilJson = JSON.parse(evilRes.stdout);
    assert.equal(evilJson.results[0].error_code, 'UNSAFE_FILENAME');
  });

  test('deterministic exit codes: 2 (usage/insecure URL), 3 (auth 401), 4 (quota 403 & rate-limit 429)', async () => {
    const homeDir = path.join(tmpRoot, 'home4');
    await fs.mkdir(homeDir, { recursive: true });

    // Exit 2: invalid flag
    const badArg = await runCli(['search', '--limit', '999', '--json'], { env: { HOME: homeDir } });
    assert.equal(badArg.code, 2);
    assert.equal(JSON.parse(badArg.stderr).ok, false);

    // Exit 2: insecure non-HTTPS remote URL
    const badUrl = await runCli(['categories', '--base-url', 'http://example.com', '--json'], {
      env: { HOME: homeDir },
    });
    assert.equal(badUrl.code, 2);
    assert.equal(JSON.parse(badUrl.stderr).error_code, 'INSECURE_BASE_URL');

    // Exit 3: missing API key on whoami
    const noAuth = await runCli(['whoami', '--base-url', baseUrl, '--json'], {
      env: { HOME: homeDir },
    });
    assert.equal(noAuth.code, 3);
    assert.equal(JSON.parse(noAuth.stderr).error_code, 'MISSING_API_KEY');

    // Exit 4: 403 ANNUAL_CREDITS_EXHAUSTED
    const outDir = path.join(tmpRoot, 'dl_err');
    const quotaErr = await runCli(
      ['download', UUID_QUOTA, '--out', outDir, '--base-url', baseUrl, '--json'],
      { env: { HOME: homeDir, BERRYAE_API_KEY: VALID_KEY_ENV } }
    );
    assert.equal(quotaErr.code, 4);

    // Exit 4: 429 DAILY_QUOTA_EXCEEDED
    const rateErr = await runCli(
      ['download', UUID_RATELIMIT, '--out', outDir, '--base-url', baseUrl, '--json'],
      { env: { HOME: homeDir, BERRYAE_API_KEY: VALID_KEY_ENV } }
    );
    assert.equal(rateErr.code, 4);
  });

  test('version 0.1.1 and spinner stays 100% silent in non-TTY, --json, and --ids-only modes', async () => {
    const homeDir = path.join(tmpRoot, 'home5');
    await fs.mkdir(homeDir, { recursive: true });

    // 1. CLI version reports 0.1.1
    const verText = await runCli(['--version'], { env: { HOME: homeDir } });
    assert.equal(verText.code, 0);
    assert.equal(verText.stdout.trim(), '0.1.1');
    assert.equal(verText.stderr, '');

    const verJson = await runCli(['--version', '--json'], { env: { HOME: homeDir } });
    assert.equal(verJson.code, 0);
    assert.deepEqual(JSON.parse(verJson.stdout), { name: '@berryae/cli', version: '0.1.1' });
    assert.equal(verJson.stderr, '');

    // 2. Non-TTY human, --json, and --ids-only commands emit 0 bytes on stderr (no spinner pollution)
    const cases = [
      ['categories', '--base-url', baseUrl],
      ['categories', '--base-url', baseUrl, '--json'],
      ['search', 'gold', '--base-url', baseUrl],
      ['search', 'gold', '--base-url', baseUrl, '--json'],
      ['search', 'gold', '--base-url', baseUrl, '--ids-only'],
      ['inspect', 'clip_001', '--base-url', baseUrl],
      ['inspect', 'clip_001', '--sidecar', '--base-url', baseUrl],
      ['whoami', '--base-url', baseUrl],
      ['download', UUID_1, '--dry-run', '--base-url', baseUrl],
    ];
    for (const args of cases) {
      const res = await runCli(args, {
        env: { HOME: homeDir, BERRYAE_API_KEY: VALID_KEY_ENV },
      });
      assert.equal(res.code, 0, `Expected exit 0 for ${args.join(' ')}: ${res.stderr}`);
      assert.equal(res.stderr, '', `Expected 0 stderr bytes for ${args.join(' ')}`);
    }

    // 3. Direct unit checks for shouldEnableSpinner guards
    const spinnerMod = await import('../dist/spinner.js');
    assert.equal(spinnerMod.shouldEnableSpinner({ isTTY: true, env: {} }), true);
    assert.equal(spinnerMod.shouldEnableSpinner({ isTTY: false, env: {} }), false);
    assert.equal(spinnerMod.shouldEnableSpinner({ isTTY: true, suppress: true, env: {} }), false);
    assert.equal(spinnerMod.shouldEnableSpinner({ isTTY: true, noColor: true, env: {} }), false);
    assert.equal(spinnerMod.shouldEnableSpinner({ isTTY: true, env: { NO_COLOR: '1' } }), false);
    assert.equal(spinnerMod.shouldEnableSpinner({ isTTY: true, env: { CI: 'true' } }), false);
    assert.equal(spinnerMod.shouldEnableSpinner({ isTTY: true, env: { CI: '1' } }), false);
  });
});
