import { CliError, EXIT_AUTH, EXIT_ERROR, mapHttpStatusToExitCode } from './errors.js';
import { CLI_USER_AGENT } from './version.js';

export interface AccountMeResponse {
  ok: true;
  user_id: string;
  key_prefix: string;
  tier: 'free' | 'tier_1' | 'tier_2' | 'tier_3';
  is_active_pass: boolean;
  credits: {
    total: number;
    used: number;
    remaining: number;
  };
  expires_at: string | null;
  fair_use: {
    used_24h: number;
    limit_24h: number;
    used_72h: number;
    limit_72h: number;
    is_throttled: boolean;
  };
  free_downloads_used: number;
  free_tier_pool_size: number;
}

export interface EasyCategoryItem {
  slug: string;
  label: string;
  count: number;
  free_count?: number;
  count_9_16?: number;
  category_1_slugs: string[];
}

export interface CanonicalCategoryItem {
  slug: string;
  label: string;
  count: number;
  easy_category: string | null;
}

export interface CategoriesResponse {
  ok: true;
  total_videos: number;
  free_tier_count: number;
  unique_micro_categories_count?: number;
  easy_categories: EasyCategoryItem[];
  canonical_categories: CanonicalCategoryItem[];
  resolutions: Record<string, number>;
  aspect_ratios: Record<string, number>;
}

export interface VideoItem {
  id: string;
  short_id?: string | null;
  original_filename: string;
  canonical_stem: string;
  title: string;
  is_free_tier: boolean;
  is_downloaded?: boolean;
  preview_url?: string | null;
  created_at: string;
  resolution?: string | null;
  aspect_ratio?: string | null;
  fps?: number | null;
  duration_sec?: number | null;
  file_size_bytes?: number | null;
  category_1?: string | null;
  category_2?: string | null;
  category_3?: string | null;
  category_4?: string | null;
  category_5?: string | null;
  camera_movement?: string | null;
  lighting_style?: string | null;
  keywords?: string[] | null;
  description?: string | null;
  ai_context_summary?: string;
}

export interface VideoListResponse {
  ok: true;
  total: number;
  limit: number;
  offset: number;
  search_mode_used?: 'hybrid' | 'keyword' | 'keyword_fallback';
  videos: VideoItem[];
}

export interface SidecarMetadataV1 {
  schema_version: string;
  provider?: string;
  url?: string;
  original_filename: string;
  canonical_stem: string;
  title: string;
  description: string;
  technical: Record<string, unknown>;
  taxonomy: Record<string, unknown>;
  cinematography: Record<string, unknown>;
  ai_context_summary: string;
  [key: string]: unknown;
}

export interface VideoDetailResponse {
  ok: true;
  video: VideoItem;
  sidecar_metadata: SidecarMetadataV1;
}

export interface DownloadResponse {
  ok: true;
  video_id: string;
  canonical_stem: string;
  format: 'both' | 'mp4' | 'json';
  reused_lease: boolean;
  expires_in_seconds: number;
  mp4_url?: string;
  json_url?: string;
  sidecar_metadata?: SidecarMetadataV1;
  remaining_credits?: number;
  timings?: Record<string, number>;
}

export interface SearchVideosParams {
  q?: string;
  easy?: string;
  category?: string;
  ids?: string[];
  resolution?: string;
  aspectRatio?: string;
  freeOnly?: boolean;
  searchMode?: 'hybrid' | 'keyword';
  locale?: string;
  downloadStatus?: 'all' | 'not_downloaded' | 'downloaded';
  excludeDownloaded?: boolean;
  limit?: number;
  offset?: number;
}

export class BerryAeClient {
  readonly baseUrl: string;
  readonly apiKey: string | null;

  constructor(baseUrl: string, apiKey: string | null) {
    this.baseUrl = baseUrl.replace(/\/+$/, '');
    this.apiKey = apiKey ? apiKey.trim() : null;
  }

  private async requestJson<T>(
    pathAndQuery: string,
    opts: {
      method?: 'GET' | 'POST';
      body?: Record<string, unknown>;
      requireAuth?: boolean;
      timeoutMs?: number;
    } = {}
  ): Promise<T> {
    if (opts.requireAuth && !this.apiKey) {
      throw new CliError(
        'Missing API key. Run `berryae auth login` or set the BERRYAE_API_KEY environment variable.',
        {
          exitCode: EXIT_AUTH,
          errorCode: 'MISSING_API_KEY',
          status: 401,
        }
      );
    }

    const headers: Record<string, string> = {
      Accept: 'application/json',
      'User-Agent': CLI_USER_AGENT,
    };

    if (this.apiKey) {
      headers.Authorization = `Bearer ${this.apiKey}`;
    }

    let payloadBody: string | undefined;
    if (opts.body !== undefined) {
      headers['Content-Type'] = 'application/json';
      payloadBody = JSON.stringify(opts.body);
    }

    let response: Response;
    try {
      response = await fetch(`${this.baseUrl}${pathAndQuery}`, {
        method: opts.method ?? 'GET',
        headers,
        body: payloadBody,
        signal: AbortSignal.timeout(opts.timeoutMs ?? 30_000),
      });
    } catch (err: unknown) {
      const msg =
        err instanceof Error && err.name === 'TimeoutError'
          ? 'Request timed out contacting BerryAE API.'
          : err instanceof Error
            ? `Network error contacting BerryAE API: ${err.message}`
            : 'Network error contacting BerryAE API.';
      throw new CliError(msg, {
        exitCode: EXIT_ERROR,
        errorCode: 'NETWORK_ERROR',
      });
    }

    const text = await response.text();
    let parsed: any = null;
    if (text) {
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = null;
      }
    }

    if (!response.ok || (parsed && parsed.ok === false)) {
      const errorCode =
        typeof parsed?.error_code === 'string' && parsed.error_code
          ? parsed.error_code
          : `HTTP_${response.status}`;
      const message =
        typeof parsed?.message === 'string' && parsed.message
          ? parsed.message
          : typeof parsed?.error === 'string' && parsed.error
            ? parsed.error
            : `API request failed with HTTP ${response.status}.`;
      throw new CliError(message, {
        exitCode: mapHttpStatusToExitCode(response.status),
        errorCode,
        status: response.status,
      });
    }

    if (!parsed || typeof parsed !== 'object') {
      throw new CliError('Received invalid JSON response from BerryAE API.', {
        exitCode: EXIT_ERROR,
        errorCode: 'INVALID_RESPONSE',
        status: response.status,
      });
    }

    return parsed as T;
  }

  async getMe(): Promise<AccountMeResponse> {
    return this.requestJson<AccountMeResponse>('/api/v1/me', {
      requireAuth: true,
    });
  }

  async getCategories(): Promise<CategoriesResponse> {
    return this.requestJson<CategoriesResponse>('/api/v1/categories');
  }

  async searchVideos(params: SearchVideosParams): Promise<VideoListResponse> {
    const sp = new URLSearchParams();
    if (params.q) sp.set('q', params.q);
    if (params.easy) sp.set('easy', params.easy);
    if (params.category) sp.set('category', params.category);
    if (params.ids && params.ids.length > 0) sp.set('ids', params.ids.join(','));
    if (params.resolution) sp.set('resolution', params.resolution);
    if (params.aspectRatio) sp.set('aspect_ratio', params.aspectRatio);
    if (params.freeOnly) sp.set('free_only', 'true');
    if (params.searchMode) sp.set('search_mode', params.searchMode);
    if (params.locale) sp.set('locale', params.locale);
    if (params.downloadStatus && params.downloadStatus !== 'all') {
      sp.set('download_status', params.downloadStatus);
    }
    if (params.excludeDownloaded) sp.set('exclude_downloaded', 'true');
    if (typeof params.limit === 'number') sp.set('limit', String(params.limit));
    if (typeof params.offset === 'number') sp.set('offset', String(params.offset));

    const qs = sp.toString();
    return this.requestJson<VideoListResponse>(`/api/v1/videos${qs ? `?${qs}` : ''}`);
  }

  async getVideoById(id: string): Promise<VideoDetailResponse> {
    return this.requestJson<VideoDetailResponse>(
      `/api/v1/videos/${encodeURIComponent(id.trim())}`
    );
  }

  async requestDownload(
    videoId: string,
    format: 'both' | 'mp4' | 'json' = 'both'
  ): Promise<DownloadResponse> {
    return this.requestJson<DownloadResponse>('/api/v1/download', {
      method: 'POST',
      requireAuth: true,
      body: {
        video_id: videoId,
        format,
      },
    });
  }
}
