# `@berryae/cli`

Official command-line interface for **[BerryAE](https://berryae.com)** — search, inspect, and download commercial AI stock videos (`720p`, `1080p`, `1440p`, `2K`, `4K`) together with structured **`berryae.sidecar.v1`** Twin `.JSON` metadata.

Zero runtime dependencies · Built for Node.js `>= 18.18` · Designed for both human video editors/developers and autonomous AI coding/video agents.

---

## Install

```bash
# Install globally
npm install -g @berryae/cli

# Or run directly without installing
npx @berryae/cli --help
```

---

## Quickstart

### 1. Authenticate (optional for browsing, required for downloads & quota)

Generate a personal API key (`berryae_live_...`) at [https://berryae.com/account#api-keys](https://berryae.com/account#api-keys):

```bash
# Interactive masked prompt (verifies key via GET /api/v1/me and saves with 0600 permissions)
berryae auth login

# Non-interactive pipe (safe for scripts — avoids shell history)
printf '%s\n' "$BERRYAE_API_KEY" | berryae auth login --key-stdin

# Or use environment variable directly (overrides ~/.berryae/config.json)
export BERRYAE_API_KEY="berryae_live_..."
```

Check your tier, remaining annual credits, and rolling fair-use quota:

```bash
berryae whoami
```

### 2. Explore Categories & Search

```bash
# List all 30 zero-overlap Easy Categories with live clip counts
berryae categories

# List all 74 canonical category_1 slugs
berryae categories --canonical

# Multilingual hybrid AI semantic + keyword search (default mode)
berryae search "moody dark gold liquid slow push in" --aspect 9:16 --resolution 1080p --limit 10

# Filter by Easy Category slug
berryae search --easy marble-pedestals --aspect 9:16 --limit 5

# Browse Free Tier curated sample clips
berryae search --free --limit 10
```

### 3. Inspect Clip Metadata & Twin `.JSON` Sidecar

```bash
# Inspect by UUID, short_id, or canonical_stem
berryae inspect <video-id-or-stem>

# Output raw berryae.sidecar.v1 JSON directly (0 Vision-LLM tokens needed)
berryae inspect <video-id-or-stem> --sidecar
```

### 4. Preview (`--dry-run`) & Download

```bash
# Preview filenames and estimated credit cost (strictly read-only — 0 credits spent)
berryae download <id1> <id2> --dry-run

# Download MP4 master + Twin .JSON sidecar (default --format both)
berryae download <id1> --out ./clips

# Unix pipe: search -> exclude already downloaded -> download up to 5 new clips
berryae search "botanical oil macro" --aspect 9:16 --exclude-downloaded --limit 5 --ids-only \
  | berryae download --out ./clips --concurrency 2 --skip-existing
```

---

## AI Agent & Automation Usage

`@berryae/cli` is built to be deterministic and machine-friendly for Claude Code, Cursor, OpenClaw, CI pipelines, and autonomous video assembly agents:

* **Environment auth:** Set `BERRYAE_API_KEY` (takes precedence over `~/.berryae/config.json`). Full API keys are never echoed in stdout, stderr, or error messages.
* **Structured JSON output:** Pass `--json` on any command for parseable JSON stdout (and clean JSON error payloads `{ ok: false, error_code, status, message }` on stderr).
* **Zero Vision-token indexing:** Use `berryae inspect <id> --sidecar` or `berryae download <id> --format json` to read `ai_context_summary`, `taxonomy`, `cinematography`, and `technical` specs without spending Vision/VLM tokens.
* **Unix composability:** Combine `berryae search ... --ids-only` with `berryae download --out ./clips --json`.
* **Just-in-time signing & atomic writes:** Signed 60-second R2 URLs are fetched immediately before streaming each clip; MP4 files stream to `.part` and atomically rename on completion, while `.json` sidecars are written directly from inline `sidecar_metadata`.

### Deterministic Exit Codes

| Exit Code | Meaning |
| :---: | :--- |
| `0` | Success |
| `1` | General, network, or runtime error |
| `2` | Invalid CLI usage, flags, or `HTTP 400` validation error |
| `3` | Authentication error (`HTTP 401`, missing or revoked API key) |
| `4` | Quota, entitlement, or fair-use rate-limit error (`HTTP 403` / `429`) |

---

## Command Reference

### Global Flags

| Flag | Description |
| :--- | :--- |
| `-h, --help` | Show root or command-specific help |
| `-v, --version` | Print CLI version |
| `--json` | Emit machine-readable JSON output |
| `--base-url <url>` | Override API base URL (default: `https://berryae.com`; non-HTTPS rejected except `localhost`/`127.0.0.1`) |
| `--no-color` | Disable ANSI colors (also respects `NO_COLOR`) |

### `berryae auth`

* `berryae auth login [--key <key>] [--key-stdin] [--no-verify] [--json]`
* `berryae auth status [--json]`
* `berryae auth logout [--json]`

### `berryae whoami` *(aliases: `quota`, `status`)*

* `berryae whoami [--json]` — Calls `GET /api/v1/me` (never returns PII/email).

### `berryae categories`

* `berryae categories [--canonical] [--json]` — Calls `GET /api/v1/categories`.

### `berryae search [query]`

* `--easy <slug>` — One of the 30 zero-overlap Easy Category slugs
* `--category <slug>` — Micro-taxonomy `category_1..category_5` slug
* `--resolution <res>` — `720p`, `1080p`, `1440p`, `2k`, `4k`
* `--aspect <ratio>` — `9:16`, `16:9`
* `--free` — Restrict to curated Free Tier sample clips
* `--mode <hybrid|keyword>` — Default `hybrid` (multilingual semantic + keyword)
* `--locale <code>` — `en`, `ar`, `tr`, `hi`, `zh`, `ru`, `es`
* `--download-status <all|not_downloaded|downloaded>` — Requires authentication
* `--exclude-downloaded` — Shorthand for `--download-status not_downloaded`
* `--limit <1-100>` — Page size (default `20`)
* `--offset <n>` — Pagination offset (default `0`)
* `--ids-only` — Print one clip UUID per line

### `berryae inspect <id>`

* `<id>` — Clip UUID, `short_id`, or `canonical_stem`
* `--sidecar` — Print raw `berryae.sidecar.v1` JSON only

### `berryae download [id...]`

* Accepts positional clip IDs and/or newline-separated IDs via piped `stdin`
* `--format <both|mp4|json>` — Asset format (default: `both`)
* `--out <dir>` — Output directory (default: `.`)
* `--concurrency <1-3>` — Parallel downloads (default: `2`, max: `3`)
* `--dry-run` — Read-only preview of filenames and estimated credits (0 credits spent)
* `--skip-existing` — Skip clips whose output files already exist on disk
* `--overwrite` — Force overwrite existing files

---

## Documentation & Links

* Developer Reference: [https://berryae.com/docs](https://berryae.com/docs)
* OpenAPI 3.1 Spec: [https://berryae.com/openapi.yaml](https://berryae.com/openapi.yaml)
* Agent Skill File: [https://berryae.com/SKILL.md](https://berryae.com/SKILL.md)
* Public Examples Repo: [https://github.com/berryae/berryae-docs](https://github.com/berryae/berryae-docs)

## License

MIT © 2026 BerryAE
