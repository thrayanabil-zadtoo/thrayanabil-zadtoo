export type VideoPlatformType = 'youtube' | 'tiktok';

export interface VideoCategory {
  id: string;
  name: string;
  order: number;
  createdAt: string;
}

export interface PlatformVideoItem {
  id: string;
  categoryId: string;
  title: string;
  description?: string;
  platform: VideoPlatformType;
  originalUrl: string;
  embedUrl: string;
  videoId: string;
  thumbnailUrl?: string;
  viewsCount: number;
  likesCount: number;
  sharesCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface PlatformVideosStorePayload {
  updatedAt: string;
  categories: VideoCategory[];
  videos: PlatformVideoItem[];
  deletedCategoryIds?: Array<{ id: string; deletedAt: string }>;
  deletedVideoIds?: Array<{ id: string; deletedAt: string }>;
}

export const DEFAULT_VIDEO_CATEGORIES: VideoCategory[] = [
  {
    id: 'cat_abusalim_10s',
    name: 'روبوت ابوسليم 10 ثواني',
    order: 1,
    createdAt: '2026-01-01T00:00:00.000Z'
  },
  {
    id: 'cat_zad_fx',
    name: 'روبوت Zad Fx',
    order: 2,
    createdAt: '2026-01-01T00:00:00.000Z'
  },
  {
    id: 'cat_install',
    name: 'طريقة التثبيت',
    order: 3,
    createdAt: '2026-01-01T00:00:00.000Z'
  },
  {
    id: 'cat_subscribe',
    name: 'طريقة الاشتراك',
    order: 4,
    createdAt: '2026-01-01T00:00:00.000Z'
  }
];

export function seedRandomViewsCount(): number {
  return Math.floor(400 + Math.random() * 401);
}

export interface ParsedVideoSource {
  platform: VideoPlatformType;
  videoId: string;
  embedUrl: string;
  thumbnailUrl?: string;
  normalizedUrl: string;
}

export function parseVideoSourceUrl(rawUrl: string): ParsedVideoSource | null {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed || !/^https?:\/\//i.test(trimmed)) return null;

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(trimmed);
  } catch {
    return null;
  }

  const host = parsedUrl.hostname.toLowerCase().replace(/^www\./, '');

  // YouTube formats: youtube.com/watch?v=, youtu.be/, youtube.com/shorts/, youtube.com/embed/, youtube.com/live/
  if (
    host === 'youtu.be' ||
    host === 'youtube.com' ||
    host === 'm.youtube.com' ||
    host === 'youtube-nocookie.com'
  ) {
    let videoId = '';
    if (host === 'youtu.be') {
      videoId = parsedUrl.pathname.replace(/^\/+/, '').split('/')[0] || '';
    } else if (parsedUrl.searchParams.get('v')) {
      videoId = String(parsedUrl.searchParams.get('v') || '');
    } else {
      const m = parsedUrl.pathname.match(/\/(?:shorts|embed|live|v)\/([A-Za-z0-9_-]{6,20})/i);
      if (m) videoId = m[1];
    }
    videoId = videoId.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 24);
    if (videoId.length < 6) return null;

    return {
      platform: 'youtube',
      videoId,
      embedUrl: `https://www.youtube-nocookie.com/embed/${videoId}?rel=0&modestbranding=1`,
      thumbnailUrl: `https://img.youtube.com/vi/${videoId}/hqdefault.jpg`,
      normalizedUrl: trimmed
    };
  }

  // TikTok formats: tiktok.com/@user/video/712345..., tiktok.com/embed/v2/712345..., vm.tiktok.com/...
  if (
    host === 'tiktok.com' ||
    host.endsWith('.tiktok.com')
  ) {
    const idMatch = parsedUrl.pathname.match(/\/(?:video|v|embed\/v2)\/(\d{8,24})/i);
    const videoId = idMatch ? idMatch[1] : '';
    return {
      platform: 'tiktok',
      videoId,
      embedUrl: videoId ? `https://www.tiktok.com/embed/v2/${videoId}` : '',
      thumbnailUrl: '',
      normalizedUrl: trimmed
    };
  }

  return null;
}

export function sanitizePlatformVideosStore(raw: any): PlatformVideosStorePayload {
  const nowIso = new Date().toISOString();
  const delCatMap = new Map<string, string>();
  const delVidMap = new Map<string, string>();

  if (Array.isArray(raw?.deletedCategoryIds)) {
    for (const d of raw.deletedCategoryIds) {
      if (d && typeof d === 'object' && d.id) {
        const id = String(d.id).trim().slice(0, 64);
        const dt = String(d.deletedAt || nowIso).slice(0, 64);
        const prev = delCatMap.get(id);
        if (!prev || dt > prev) delCatMap.set(id, dt);
      }
    }
  }

  if (Array.isArray(raw?.deletedVideoIds)) {
    for (const d of raw.deletedVideoIds) {
      if (d && typeof d === 'object' && d.id) {
        const id = String(d.id).trim().slice(0, 64);
        const dt = String(d.deletedAt || nowIso).slice(0, 64);
        const prev = delVidMap.get(id);
        if (!prev || dt > prev) delVidMap.set(id, dt);
      }
    }
  }

  const catMap = new Map<string, VideoCategory>();
  for (const defCat of DEFAULT_VIDEO_CATEGORIES) {
    if (!delCatMap.has(defCat.id)) {
      catMap.set(defCat.id, { ...defCat });
    }
  }

  if (Array.isArray(raw?.categories)) {
    for (let i = 0; i < raw.categories.length; i++) {
      const c = raw.categories[i];
      if (!c || typeof c !== 'object') continue;
      const id = String(c.id || '').trim().slice(0, 64);
      const name = String(c.name || '').trim().slice(0, 80);
      if (!id || !name) continue;
      const cCreated = String(c.createdAt || nowIso).slice(0, 64);
      const delAt = delCatMap.get(id);
      if (delAt && delAt >= cCreated) continue;
      catMap.set(id, {
        id,
        name,
        order: Number.isFinite(Number(c.order)) ? Number(c.order) : i + 1,
        createdAt: cCreated
      });
    }
  }

  const vidMap = new Map<string, PlatformVideoItem>();
  if (Array.isArray(raw?.videos)) {
    for (const v of raw.videos) {
      if (!v || typeof v !== 'object') continue;
      const id = String(v.id || '').trim().slice(0, 64);
      const title = String(v.title || '').trim().slice(0, 140);
      const originalUrl = String(v.originalUrl || '').trim().slice(0, 600);
      if (!id || !title || !originalUrl) continue;

      const updatedAt = String(v.updatedAt || v.createdAt || nowIso).slice(0, 64);
      const createdAt = String(v.createdAt || updatedAt).slice(0, 64);
      const delAt = delVidMap.get(id);
      if (delAt && delAt >= updatedAt) continue;

      const parsed = parseVideoSourceUrl(originalUrl);
      const platform: VideoPlatformType =
        v.platform === 'tiktok' ? 'tiktok' : parsed?.platform || 'youtube';
      const videoId = String(v.videoId || parsed?.videoId || '').trim().slice(0, 64);
      const embedUrl = String(v.embedUrl || parsed?.embedUrl || '').trim().slice(0, 600);
      const thumbnailUrl = String(v.thumbnailUrl || parsed?.thumbnailUrl || '').trim().slice(0, 600);
      const categoryId = String(v.categoryId || '').trim().slice(0, 64);

      const rawViews = Number(v.viewsCount);
      const viewsCount = Number.isFinite(rawViews) && rawViews >= 0 ? Math.round(rawViews) : seedRandomViewsCount();
      const rawLikes = Number(v.likesCount);
      const likesCount = Number.isFinite(rawLikes) && rawLikes >= 0 ? Math.round(rawLikes) : 0;
      const rawShares = Number(v.sharesCount);
      const sharesCount = Number.isFinite(rawShares) && rawShares >= 0 ? Math.round(rawShares) : 0;

      vidMap.set(id, {
        id,
        categoryId: catMap.has(categoryId) ? categoryId : (Array.from(catMap.values())[0]?.id || 'cat_abusalim_10s'),
        title,
        description: String(v.description || '').trim().slice(0, 400),
        platform,
        originalUrl,
        embedUrl,
        videoId,
        thumbnailUrl,
        viewsCount,
        likesCount,
        sharesCount,
        createdAt,
        updatedAt
      });
    }
  }

  return {
    updatedAt: String(raw?.updatedAt || nowIso).slice(0, 64),
    categories: Array.from(catMap.values()).sort((a, b) => a.order - b.order),
    videos: Array.from(vidMap.values())
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
      .slice(0, 200),
    deletedCategoryIds: Array.from(delCatMap.entries()).map(([id, deletedAt]) => ({ id, deletedAt })).slice(-100),
    deletedVideoIds: Array.from(delVidMap.entries()).map(([id, deletedAt]) => ({ id, deletedAt })).slice(-200)
  };
}

export function mergePlatformVideosStores(
  primary?: Partial<PlatformVideosStorePayload> | null,
  secondary?: Partial<PlatformVideosStorePayload> | null
): PlatformVideosStorePayload {
  const a = sanitizePlatformVideosStore(primary || {});
  const b = sanitizePlatformVideosStore(secondary || {});

  const delCatMap = new Map<string, string>();
  for (const d of [...(a.deletedCategoryIds || []), ...(b.deletedCategoryIds || [])]) {
    const prev = delCatMap.get(d.id);
    if (!prev || d.deletedAt > prev) delCatMap.set(d.id, d.deletedAt);
  }

  const delVidMap = new Map<string, string>();
  for (const d of [...(a.deletedVideoIds || []), ...(b.deletedVideoIds || [])]) {
    const prev = delVidMap.get(d.id);
    if (!prev || d.deletedAt > prev) delVidMap.set(d.id, d.deletedAt);
  }

  const catMap = new Map<string, VideoCategory>();
  for (const c of [...a.categories, ...b.categories]) {
    const delAt = delCatMap.get(c.id);
    if (delAt && delAt >= c.createdAt) continue;
    const prev = catMap.get(c.id);
    if (!prev || c.createdAt > prev.createdAt) {
      catMap.set(c.id, c);
    }
  }

  const vidMap = new Map<string, PlatformVideoItem>();
  for (const v of [...a.videos, ...b.videos]) {
    const delAt = delVidMap.get(v.id);
    if (delAt && delAt >= v.updatedAt) continue;
    const prev = vidMap.get(v.id);
    if (!prev) {
      vidMap.set(v.id, v);
    } else {
      const winner = v.updatedAt >= prev.updatedAt ? v : prev;
      vidMap.set(v.id, {
        ...winner,
        viewsCount: Math.max(prev.viewsCount, v.viewsCount),
        likesCount: Math.max(prev.likesCount, v.likesCount),
        sharesCount: Math.max(prev.sharesCount, v.sharesCount)
      });
    }
  }

  const maxUpdated = [a.updatedAt, b.updatedAt].filter(Boolean).sort().pop() || new Date().toISOString();

  return sanitizePlatformVideosStore({
    updatedAt: maxUpdated,
    categories: Array.from(catMap.values()),
    videos: Array.from(vidMap.values()),
    deletedCategoryIds: Array.from(delCatMap.entries()).map(([id, deletedAt]) => ({ id, deletedAt })),
    deletedVideoIds: Array.from(delVidMap.entries()).map(([id, deletedAt]) => ({ id, deletedAt }))
  });
}
