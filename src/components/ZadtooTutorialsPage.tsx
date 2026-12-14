import React, { useEffect, useMemo, useState } from 'react';
import {
  Play,
  Heart,
  Share2,
  Eye,
  Plus,
  Trash2,
  ExternalLink,
  FolderPlus,
  Check,
  Video,
  AlertCircle,
  Loader2,
  X,
  RefreshCw,
  ShieldCheck
} from 'lucide-react';
import {
  DEFAULT_VIDEO_CATEGORIES,
  PlatformVideoItem,
  PlatformVideosStorePayload,
  mergePlatformVideosStores,
  parseVideoSourceUrl,
  sanitizePlatformVideosStore,
  seedRandomViewsCount
} from '../types/platformVideos';
import {
  isFirebaseAdminSignedIn,
  loadCloudPlatformVideos,
  saveCloudPlatformVideos,
  signInAdminWithGoogle,
  subscribeFirebaseAdminAuth
} from '../firebase';

interface ZadtooTutorialsPageProps {
  isAdmin: boolean;
  adminToken?: string;
  initialVideoId?: string | null;
}

const LIKED_VIDEOS_STORAGE_KEY = 'zad_liked_videos_v1';

function readLikedIds(): Set<string> {
  try {
    const raw = localStorage.getItem(LIKED_VIDEOS_STORAGE_KEY);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? new Set(parsed.map((x) => String(x))) : new Set();
  } catch {
    return new Set();
  }
}

function writeLikedIds(ids: Set<string>) {
  try {
    localStorage.setItem(LIKED_VIDEOS_STORAGE_KEY, JSON.stringify(Array.from(ids).slice(-400)));
  } catch {}
}

export const ZadtooTutorialsPage: React.FC<ZadtooTutorialsPageProps> = ({
  isAdmin,
  adminToken,
  initialVideoId
}) => {
  const [store, setStore] = useState<PlatformVideosStorePayload>(() =>
    sanitizePlatformVideosStore({
      categories: DEFAULT_VIDEO_CATEGORIES,
      videos: []
    })
  );
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [selectedCategoryId, setSelectedCategoryId] = useState<string>('all');
  const [playingVideoIds, setPlayingVideoIds] = useState<Set<string>>(() =>
    initialVideoId ? new Set([initialVideoId]) : new Set()
  );
  const [viewedThisSessionIds, setViewedThisSessionIds] = useState<Set<string>>(() => new Set());
  const [likedIds, setLikedIds] = useState<Set<string>>(() => readLikedIds());
  const [copiedShareId, setCopiedShareId] = useState<string | null>(null);

  // Admin: Add new category state
  const [showAddCategory, setShowAddCategory] = useState<boolean>(false);
  const [newCategoryName, setNewCategoryName] = useState<string>('');
  const [isSavingCategory, setIsSavingCategory] = useState<boolean>(false);
  const [confirmDeleteCatId, setConfirmDeleteCatId] = useState<string | null>(null);

  // Admin: Add new video state
  const [showAddVideoForm, setShowAddVideoForm] = useState<boolean>(false);
  const [videoTitle, setVideoTitle] = useState<string>('');
  const [videoCategoryId, setVideoCategoryId] = useState<string>('cat_abusalim_10s');
  const [videoUrl, setVideoUrl] = useState<string>('');
  const [videoDesc, setVideoDesc] = useState<string>('');
  const [isSavingVideo, setIsSavingVideo] = useState<boolean>(false);
  const [confirmDeleteVideoId, setConfirmDeleteVideoId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; message: string; needsGoogleLink?: boolean } | null>(null);
  const [pendingCloudSyncStore, setPendingCloudSyncStore] = useState<PlatformVideosStorePayload | null>(null);
  const [isLinkingGoogle, setIsLinkingGoogle] = useState<boolean>(false);
  const [isFirebaseLinked, setIsFirebaseLinked] = useState<boolean>(() => isFirebaseAdminSignedIn());

  useEffect(() => {
    return subscribeFirebaseAdminAuth((signedIn) => {
      setIsFirebaseLinked(Boolean(signedIn));
    });
  }, []);

  const authHeaders = (includeJson = true): Record<string, string> => {
    const h: Record<string, string> = {};
    if (includeJson) h['Content-Type'] = 'application/json';
    if (adminToken) h['Authorization'] = `Bearer ${adminToken}`;
    return h;
  };

  const handleLinkGoogleAndPublish = async () => {
    setIsLinkingGoogle(true);
    try {
      const authRes = await signInAdminWithGoogle();
      if (!authRes.ok) {
        setFeedback({
          type: 'error',
          message: authRes.error || 'تعذر ربط حساب Google للمشرف.',
          needsGoogleLink: true
        });
        return;
      }
      setIsFirebaseLinked(true);
      const targetStore = pendingCloudSyncStore || store;
      const saved = await saveCloudPlatformVideos(targetStore);
      if (saved) {
        setPendingCloudSyncStore(null);
        await fetchVideosStore();
        setFeedback({
          type: 'success',
          message: 'تم ربط حساب Google ومزامنة جميع الفيديوهات مع الموقع والرابط المختصر بنجاح ✓'
        });
      } else {
        setFeedback({
          type: 'error',
          message: 'تم الربط ولكن تعذر الحفظ في السحابة، يرجى المحاولة مرة أخرى.',
          needsGoogleLink: true
        });
      }
    } finally {
      setIsLinkingGoogle(false);
    }
  };

  const fetchVideosStore = async () => {
    setIsLoading(true);
    try {
      const [apiRes, cloudStore] = await Promise.all([
        fetch('/api/videos', { cache: 'no-store', credentials: 'include' })
          .then(async (r) => {
            const ct = r.headers.get('content-type') || '';
            if (!r.ok || !ct.includes('application/json')) return null;
            return r.json();
          })
          .catch(() => null),
        loadCloudPlatformVideos().catch(() => null)
      ]);

      const serverStore = apiRes?.ok && apiRes.store ? sanitizePlatformVideosStore(apiRes.store) : null;
      let merged: PlatformVideosStorePayload;
      if (serverStore && cloudStore) {
        merged = mergePlatformVideosStores(serverStore, cloudStore);
      } else if (serverStore) {
        merged = serverStore;
      } else if (cloudStore) {
        merged = cloudStore;
      } else {
        merged = sanitizePlatformVideosStore({ categories: DEFAULT_VIDEO_CATEGORIES, videos: [] });
      }
      setStore(merged);

      if (merged.categories.length > 0 && !merged.categories.some((c) => c.id === videoCategoryId)) {
        setVideoCategoryId(merged.categories[0].id);
      }
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    fetchVideosStore();
  }, []);

  useEffect(() => {
    if (initialVideoId) {
      setPlayingVideoIds((prev) => new Set([...prev, initialVideoId]));
    }
  }, [initialVideoId]);

  useEffect(() => {
    if (selectedCategoryId !== 'all' && store.categories.some((c) => c.id === selectedCategoryId)) {
      setVideoCategoryId(selectedCategoryId);
    } else if (store.categories.length > 0 && !store.categories.some((c) => c.id === videoCategoryId)) {
      setVideoCategoryId(store.categories[0].id);
    }
  }, [selectedCategoryId, store.categories]);

  const parsedPreviewUrl = useMemo(() => parseVideoSourceUrl(videoUrl), [videoUrl]);

  const categoryCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const v of store.videos) {
      counts.set(v.categoryId, (counts.get(v.categoryId) || 0) + 1);
    }
    return counts;
  }, [store.videos]);

  const categoryNameMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const c of store.categories) {
      map.set(c.id, c.name);
    }
    return map;
  }, [store.categories]);

  const filteredVideos = useMemo(() => {
    const list =
      selectedCategoryId === 'all'
        ? store.videos
        : store.videos.filter((v) => v.categoryId === selectedCategoryId);
    if (!initialVideoId) return list;
    const pinned = list.find((v) => v.id === initialVideoId);
    if (!pinned) return list;
    return [pinned, ...list.filter((v) => v.id !== initialVideoId)];
  }, [store.videos, selectedCategoryId, initialVideoId]);

  const handleAddCategory = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = newCategoryName.trim();
    if (clean.length < 2) {
      setFeedback({ type: 'error', message: 'يرجى كتابة اسم القسم (حرفين على الأقل)' });
      return;
    }
    setIsSavingCategory(true);
    setFeedback(null);
    try {
      let res: Response | null = null;
      try {
        res = await fetch('/api/videos/categories', {
          method: 'POST',
          cache: 'no-store',
          credentials: 'include',
          headers: authHeaders(true),
          body: JSON.stringify({ name: clean })
        });
      } catch (_netErr) {
        res = null;
      }

      const ct = res ? res.headers.get('content-type') || '' : '';
      if (!res || !ct.includes('application/json') || res.status >= 500) {
        const existsLocal = store.categories.some(
          (c) => c.name.trim().toLowerCase() === clean.toLowerCase()
        );
        if (existsLocal) {
          setFeedback({ type: 'error', message: 'هذا القسم موجود بالفعل' });
          return;
        }
        const nowIso = new Date().toISOString();
        const maxOrder = store.categories.reduce((acc, c) => Math.max(acc, c.order || 0), 0);
        const newCat = {
          id: `cat_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          name: clean,
          order: maxOrder + 1,
          createdAt: nowIso
        };
        const candidateStore = sanitizePlatformVideosStore({
          ...store,
          updatedAt: nowIso,
          categories: [...store.categories, newCat]
        });
        if (!isFirebaseAdminSignedIn()) {
          setPendingCloudSyncStore(candidateStore);
          setFeedback({
            type: 'error',
            message: 'لإضافة القسم ونشره على هذا الرابط الثابت، يرجى ربط حساب المشرف (Google) أولاً.',
            needsGoogleLink: true
          });
          return;
        }
        const cloudOk = await saveCloudPlatformVideos(candidateStore);
        if (!cloudOk) {
          setPendingCloudSyncStore(candidateStore);
          setFeedback({
            type: 'error',
            message: 'تعذر حفظ القسم في السحابة، تأكد من ربط حساب Google للمشرف.',
            needsGoogleLink: true
          });
          return;
        }
        setStore(candidateStore);
        setPendingCloudSyncStore(null);
        setNewCategoryName('');
        setShowAddCategory(false);
        setSelectedCategoryId(newCat.id);
        setVideoCategoryId(newCat.id);
        setFeedback({ type: 'success', message: `تمت إضافة قسم "${clean}" ومزامنته سحابياً بنجاح ✓` });
        return;
      }

      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.ok || !data?.store) {
        setFeedback({ type: 'error', message: data?.error || 'تعذر إضافة القسم' });
        return;
      }
      const nextStore = mergePlatformVideosStores(data.store, store);
      setStore(nextStore);
      setNewCategoryName('');
      setShowAddCategory(false);
      if (data.category?.id) {
        setSelectedCategoryId(data.category.id);
        setVideoCategoryId(data.category.id);
      }
      const clientCloudOk = await saveCloudPlatformVideos(nextStore).catch(() => false);
      const fullyPublished = Boolean(data?.cloudSynced) || clientCloudOk;
      if (fullyPublished) {
        setPendingCloudSyncStore(null);
        setFeedback({ type: 'success', message: `تمت إضافة قسم "${clean}" ونشره سحابياً بنجاح ✓` });
      } else {
        setPendingCloudSyncStore(nextStore);
        setFeedback({
          type: 'error',
          message: `تمت إضافة قسم "${clean}" محلياً فقط، لكنه يحتاج ربط حساب Google ليظهر على الموقع والرابط المختصر.`,
          needsGoogleLink: true
        });
      }
    } catch {
      setFeedback({ type: 'error', message: 'حدث خطأ أثناء إضافة القسم' });
    } finally {
      setIsSavingCategory(false);
    }
  };

  const handleDeleteCategory = async (catId: string) => {
    if (confirmDeleteCatId !== catId) {
      setConfirmDeleteCatId(catId);
      return;
    }
    setConfirmDeleteCatId(null);
    setFeedback(null);
    try {
      let res: Response | null = null;
      try {
        res = await fetch(`/api/videos/categories/${encodeURIComponent(catId)}`, {
          method: 'DELETE',
          cache: 'no-store',
          credentials: 'include',
          headers: authHeaders(false)
        });
      } catch (_netErr) {
        res = null;
      }

      const ct = res ? res.headers.get('content-type') || '' : '';
      if (!res || !ct.includes('application/json') || res.status >= 500) {
        if (store.categories.length <= 1) {
          setFeedback({ type: 'error', message: 'يجب الإبقاء على قسم واحد على الأقل' });
          return;
        }
        const nowIso = new Date().toISOString();
        const removedVideoTombstones = store.videos
          .filter((v) => v.categoryId === catId)
          .map((v) => ({ id: v.id, deletedAt: nowIso }));
        const candidateStore = sanitizePlatformVideosStore({
          ...store,
          updatedAt: nowIso,
          categories: store.categories.filter((c) => c.id !== catId),
          videos: store.videos.filter((v) => v.categoryId !== catId),
          deletedCategoryIds: [...(store.deletedCategoryIds || []), { id: catId, deletedAt: nowIso }],
          deletedVideoIds: [...(store.deletedVideoIds || []), ...removedVideoTombstones]
        });
        if (!isFirebaseAdminSignedIn()) {
          setPendingCloudSyncStore(candidateStore);
          setFeedback({
            type: 'error',
            message: 'لحذف القسم من الموقع والرابط المختصر، يرجى ربط حساب المشرف (Google).',
            needsGoogleLink: true
          });
          return;
        }
        const cloudOk = await saveCloudPlatformVideos(candidateStore);
        if (!cloudOk) {
          setPendingCloudSyncStore(candidateStore);
          setFeedback({
            type: 'error',
            message: 'تعذر حفظ الحذف في السحابة، يرجى ربط حساب Google للمشرف.',
            needsGoogleLink: true
          });
          return;
        }
        setStore(candidateStore);
        setPendingCloudSyncStore(null);
        if (selectedCategoryId === catId) setSelectedCategoryId('all');
        setFeedback({ type: 'success', message: 'تم حذف القسم من الموقع والسحابة بنجاح ✓' });
        return;
      }

      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.ok || !data?.store) {
        setFeedback({ type: 'error', message: data?.error || 'تعذر حذف القسم' });
        return;
      }
      const nextStore = mergePlatformVideosStores(data.store, store);
      setStore(nextStore);
      if (selectedCategoryId === catId) {
        setSelectedCategoryId('all');
      }
      const clientCloudOk = await saveCloudPlatformVideos(nextStore).catch(() => false);
      const fullyPublished = Boolean(data?.cloudSynced) || clientCloudOk;
      if (fullyPublished) {
        setPendingCloudSyncStore(null);
        setFeedback({ type: 'success', message: 'تم حذف القسم ومزامنته بنجاح ✓' });
      } else {
        setPendingCloudSyncStore(nextStore);
        setFeedback({
          type: 'error',
          message: 'تم حذف القسم محلياً، اضغط ربط Google لتطبيق الحذف على الرابط المختصر والموقع.',
          needsGoogleLink: true
        });
      }
    } catch {
      setFeedback({ type: 'error', message: 'تعذر حذف القسم من الخادم' });
    }
  };

  const handleAddVideo = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanTitle = videoTitle.trim();
    const cleanUrl = videoUrl.trim();
    if (cleanTitle.length < 2) {
      setFeedback({ type: 'error', message: 'يرجى كتابة عنوان واضح للفيديو' });
      return;
    }
    if (!cleanUrl) {
      setFeedback({ type: 'error', message: 'يرجى لصق رابط يوتيوب أو تيك توك' });
      return;
    }
    setIsSavingVideo(true);
    setFeedback(null);
    try {
      let res: Response | null = null;
      try {
        res = await fetch('/api/videos', {
          method: 'POST',
          cache: 'no-store',
          credentials: 'include',
          headers: authHeaders(true),
          body: JSON.stringify({
            title: cleanTitle,
            description: videoDesc.trim(),
            categoryId: videoCategoryId,
            url: cleanUrl
          })
        });
      } catch (_netErr) {
        res = null;
      }

      const ct = res ? res.headers.get('content-type') || '' : '';
      if (!res || !ct.includes('application/json') || res.status >= 500) {
        const parsed = parseVideoSourceUrl(cleanUrl);
        if (!parsed) {
          setFeedback({ type: 'error', message: 'الرابط غير مدعوم — يُسمح فقط بروابط YouTube أو TikTok' });
          return;
        }
        if (parsed.platform === 'tiktok' && !parsed.videoId) {
          setFeedback({
            type: 'error',
            message: 'يرجى لصق رابط فيديو تيك توك الكامل الذي يحتوي على /video/ ليتم تشغيله مباشرة على هذا الرابط'
          });
          return;
        }
        const nowIso = new Date().toISOString();
        const targetCatId = store.categories.some((c) => c.id === videoCategoryId)
          ? videoCategoryId
          : store.categories[0]?.id || 'cat_abusalim_10s';
        const newVideo: PlatformVideoItem = {
          id: `vid_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
          categoryId: targetCatId,
          title: cleanTitle,
          description: videoDesc.trim(),
          platform: parsed.platform,
          originalUrl: parsed.normalizedUrl,
          embedUrl: parsed.embedUrl,
          videoId: parsed.videoId,
          thumbnailUrl: parsed.thumbnailUrl || '',
          viewsCount: seedRandomViewsCount(),
          likesCount: 0,
          sharesCount: 0,
          createdAt: nowIso,
          updatedAt: nowIso
        };
        const candidateStore = sanitizePlatformVideosStore({
          ...store,
          updatedAt: nowIso,
          videos: [newVideo, ...store.videos]
        });
        if (!isFirebaseAdminSignedIn()) {
          setPendingCloudSyncStore(candidateStore);
          setFeedback({
            type: 'error',
            message: 'لنشر الفيديو على هذا الرابط الثابت وحفظه لجميع الزوار، يرجى ربط حساب Google للمشرف أولاً.',
            needsGoogleLink: true
          });
          return;
        }
        const cloudOk = await saveCloudPlatformVideos(candidateStore);
        if (!cloudOk) {
          setPendingCloudSyncStore(candidateStore);
          setFeedback({
            type: 'error',
            message: 'تعذر حفظ الفيديو في السحابة، يرجى ربط حساب Google للمشرف.',
            needsGoogleLink: true
          });
          return;
        }
        setStore(candidateStore);
        setPendingCloudSyncStore(null);
        setVideoTitle('');
        setVideoUrl('');
        setVideoDesc('');
        setShowAddVideoForm(false);
        if (selectedCategoryId !== 'all' && selectedCategoryId !== targetCatId) {
          setSelectedCategoryId(targetCatId);
        }
        setPlayingVideoIds((prev) => new Set([...prev, newVideo.id]));
        setFeedback({
          type: 'success',
          message: 'تم نشر الفيديو وحفظه في السحابة لجميع الزوار والموقع المختصر بنجاح ✓'
        });
        return;
      }

      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.ok || !data?.store) {
        setFeedback({ type: 'error', message: data?.error || 'تعذر إضافة الفيديو — تأكد من صحة الرابط' });
        return;
      }
      const nextStore = mergePlatformVideosStores(data.store, store);
      setStore(nextStore);
      setVideoTitle('');
      setVideoUrl('');
      setVideoDesc('');
      setShowAddVideoForm(false);
      if (selectedCategoryId !== 'all' && selectedCategoryId !== videoCategoryId) {
        setSelectedCategoryId(videoCategoryId);
      }
      if (data.video?.id) {
        setPlayingVideoIds((prev) => new Set([...prev, data.video.id]));
      }
      const clientCloudOk = await saveCloudPlatformVideos(nextStore).catch(() => false);
      const fullyPublished = Boolean(data?.cloudSynced) || clientCloudOk;
      if (fullyPublished) {
        setPendingCloudSyncStore(null);
        setFeedback({
          type: 'success',
          message: 'تم نشر الفيديو ومزامنته سحابياً على بيئة العمل والموقع المختصر بنجاح ✓'
        });
      } else {
        setPendingCloudSyncStore(nextStore);
        setFeedback({
          type: 'error',
          message: 'تمت إضافة الفيديو في بيئة العمل فقط — اضغط على "ربط Google للنشر على الموقع" ليظهر على الرابط المختصر والموقع المنشور.',
          needsGoogleLink: true
        });
      }
    } catch {
      setFeedback({ type: 'error', message: 'تعذر الاتصال بالخادم لإضافة الفيديو' });
    } finally {
      setIsSavingVideo(false);
    }
  };

  const handleDeleteVideo = async (vidId: string) => {
    if (confirmDeleteVideoId !== vidId) {
      setConfirmDeleteVideoId(vidId);
      return;
    }
    setConfirmDeleteVideoId(null);
    setFeedback(null);
    try {
      let res: Response | null = null;
      try {
        res = await fetch(`/api/videos/${encodeURIComponent(vidId)}`, {
          method: 'DELETE',
          cache: 'no-store',
          credentials: 'include',
          headers: authHeaders(false)
        });
      } catch (_netErr) {
        res = null;
      }

      const ct = res ? res.headers.get('content-type') || '' : '';
      if (!res || !ct.includes('application/json') || res.status >= 500) {
        const nowIso = new Date().toISOString();
        const candidateStore = sanitizePlatformVideosStore({
          ...store,
          updatedAt: nowIso,
          videos: store.videos.filter((v) => v.id !== vidId),
          deletedVideoIds: [...(store.deletedVideoIds || []), { id: vidId, deletedAt: nowIso }]
        });
        if (!isFirebaseAdminSignedIn()) {
          setPendingCloudSyncStore(candidateStore);
          setFeedback({
            type: 'error',
            message: 'لحذف الفيديو نهائياً من الموقع والرابط المختصر، يرجى ربط حساب المشرف (Google).',
            needsGoogleLink: true
          });
          return;
        }
        const cloudOk = await saveCloudPlatformVideos(candidateStore);
        if (!cloudOk) {
          setPendingCloudSyncStore(candidateStore);
          setFeedback({
            type: 'error',
            message: 'تعذر حذف الفيديو من السحابة، يرجى ربط حساب Google للمشرف.',
            needsGoogleLink: true
          });
          return;
        }
        setStore(candidateStore);
        setPendingCloudSyncStore(null);
        setFeedback({ type: 'success', message: 'تم حذف الفيديو نهائياً من السحابة بنجاح ✓' });
        return;
      }

      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.ok || !data?.store) {
        setFeedback({ type: 'error', message: data?.error || 'تعذر حذف الفيديو' });
        return;
      }
      const nextStore = mergePlatformVideosStores(data.store, store);
      setStore(nextStore);
      const clientCloudOk = await saveCloudPlatformVideos(nextStore).catch(() => false);
      const fullyPublished = Boolean(data?.cloudSynced) || clientCloudOk;
      if (fullyPublished) {
        setPendingCloudSyncStore(null);
        setFeedback({ type: 'success', message: 'تم حذف الفيديو ومزامنته بنجاح ✓' });
      } else {
        setPendingCloudSyncStore(nextStore);
        setFeedback({
          type: 'error',
          message: 'تم حذف الفيديو محلياً، اضغط ربط Google لتطبيق الحذف على الرابط المختصر والموقع.',
          needsGoogleLink: true
        });
      }
    } catch {
      setFeedback({ type: 'error', message: 'حدث خطأ أثناء حذف الفيديو' });
    }
  };

  const sendInteract = async (vidId: string, action: 'view' | 'like' | 'unlike' | 'share') => {
    try {
      const res = await fetch(`/api/videos/${encodeURIComponent(vidId)}/interact`, {
        method: 'POST',
        cache: 'no-store',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action })
      });
      const ct = res.headers.get('content-type') || '';
      if (!res.ok || !ct.includes('application/json')) return;
      const data = await res.json().catch(() => ({}));
      if (data?.ok && data.video) {
        setStore((prev) => {
          const updatedStore = sanitizePlatformVideosStore({
            ...prev,
            updatedAt: data.video.updatedAt || prev.updatedAt,
            videos: prev.videos.map((v) => (v.id === vidId ? data.video : v))
          });
          if (isAdmin && isFirebaseAdminSignedIn()) {
            saveCloudPlatformVideos(updatedStore).catch(() => false);
          }
          return updatedStore;
        });
      }
    } catch {}
  };

  const handlePlayVideo = (video: PlatformVideoItem) => {
    setPlayingVideoIds((prev) => new Set([...prev, video.id]));
    if (!viewedThisSessionIds.has(video.id)) {
      setViewedThisSessionIds((prev) => new Set([...prev, video.id]));
      setStore((prev) => ({
        ...prev,
        videos: prev.videos.map((v) =>
          v.id === video.id ? { ...v, viewsCount: v.viewsCount + 1 } : v
        )
      }));
      sendInteract(video.id, 'view');
    }
  };

  const handleToggleLike = (video: PlatformVideoItem) => {
    const alreadyLiked = likedIds.has(video.id);
    const nextLiked = new Set(likedIds);
    if (alreadyLiked) {
      nextLiked.delete(video.id);
    } else {
      nextLiked.add(video.id);
    }
    setLikedIds(nextLiked);
    writeLikedIds(nextLiked);

    setStore((prev) => ({
      ...prev,
      videos: prev.videos.map((v) =>
        v.id === video.id
          ? { ...v, likesCount: Math.max(0, v.likesCount + (alreadyLiked ? -1 : 1)) }
          : v
      )
    }));

    sendInteract(video.id, alreadyLiked ? 'unlike' : 'like');
  };

  const handleShareVideo = async (video: PlatformVideoItem) => {
    const shareUrl =
      typeof window !== 'undefined'
        ? `${window.location.origin}/?tab=tutorials&video=${encodeURIComponent(video.id)}`
        : video.originalUrl;

    try {
      if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
        await navigator.share({
          title: `${video.title} | ZAD FX`,
          text: video.description || video.title,
          url: shareUrl
        });
      } else if (typeof navigator !== 'undefined' && navigator.clipboard) {
        await navigator.clipboard.writeText(shareUrl);
      }
    } catch {
      try {
        if (typeof navigator !== 'undefined' && navigator.clipboard) {
          await navigator.clipboard.writeText(shareUrl);
        }
      } catch {}
    }

    setCopiedShareId(video.id);
    setTimeout(() => {
      setCopiedShareId((cur) => (cur === video.id ? null : cur));
    }, 2400);

    setStore((prev) => ({
      ...prev,
      videos: prev.videos.map((v) =>
        v.id === video.id ? { ...v, sharesCount: v.sharesCount + 1 } : v
      )
    }));
    sendInteract(video.id, 'share');
  };

  return (
    <div className="min-h-screen bg-[#F8FAFC] text-slate-800 py-8 sm:py-12" dir="rtl">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 space-y-6">
        {/* Page Header */}
        <div className="bg-white border border-slate-200 rounded-2xl p-6 sm:p-8 shadow-xs flex flex-col md:flex-row md:items-center justify-between gap-5">
          <div className="space-y-2">
            <div className="inline-flex items-center gap-2 text-xs font-extrabold text-emerald-700">
              <Video className="w-4 h-4 text-emerald-600" />
              <span>مكتبة الشروحات المرئية الرسمية</span>
            </div>
            <h1 className="text-2xl sm:text-3xl font-black text-slate-900">
              فيديوهات وشروحات المنصة والروبوتات
            </h1>
            <p className="text-sm text-slate-600 max-w-2xl leading-relaxed">
              شروحات عملية خطوة بخطوة لتشغيل وضبط روبوت أبوسليم 10 ثواني، وروبوت Zad Fx، وطريقة التثبيت والاشتراك — تُشغّل مباشرة داخل الموقع.
            </p>
          </div>

          {isAdmin && (
            <div className="flex flex-wrap items-center gap-2.5 shrink-0">
              <button
                type="button"
                onClick={() => fetchVideosStore()}
                disabled={isLoading}
                className="min-h-[44px] px-3.5 py-2.5 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-xs sm:text-sm font-bold flex items-center gap-1.5 cursor-pointer transition-colors"
                title="تحديث الفيديوهات من السحابة"
              >
                <RefreshCw className={`w-4 h-4 text-emerald-600 ${isLoading ? 'animate-spin' : ''}`} />
                <span>تحديث</span>
              </button>
              {!isFirebaseLinked && (
                <button
                  type="button"
                  onClick={handleLinkGoogleAndPublish}
                  disabled={isLinkingGoogle}
                  className="min-h-[44px] px-3.5 py-2.5 rounded-xl border border-amber-300 bg-amber-50 hover:bg-amber-100 text-amber-900 text-xs sm:text-sm font-extrabold flex items-center gap-1.5 cursor-pointer transition-colors"
                >
                  <ShieldCheck className="w-4 h-4 text-amber-600" />
                  <span>{isLinkingGoogle ? 'جاري الربط...' : 'ربط Google للنشر على الموقع'}</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  setShowAddCategory((v) => !v);
                  setShowAddVideoForm(false);
                }}
                className="min-h-[44px] px-4 py-2.5 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-xs sm:text-sm font-bold flex items-center gap-2 cursor-pointer transition-colors"
              >
                <FolderPlus className="w-4 h-4 text-sky-600" />
                <span>إضافة قسم جديد</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setShowAddVideoForm((v) => !v);
                  setShowAddCategory(false);
                }}
                className="min-h-[44px] px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs sm:text-sm font-extrabold flex items-center gap-2 cursor-pointer shadow-xs transition-colors"
              >
                <Plus className="w-4 h-4" />
                <span>إضافة فيديو (يوتيوب / تيك توك)</span>
              </button>
            </div>
          )}
        </div>

        {/* Feedback Banner */}
        {feedback && (
          <div
            className={`px-4 py-3 rounded-xl border text-xs sm:text-sm font-bold flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
              feedback.type === 'success'
                ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                : 'bg-rose-50 border-rose-200 text-rose-800'
            }`}
          >
            <div className="flex items-center gap-2">
              {feedback.type === 'success' ? (
                <Check className="w-4 h-4 text-emerald-600 shrink-0" />
              ) : (
                <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
              )}
              <span>{feedback.message}</span>
            </div>
            <div className="flex items-center gap-2 shrink-0 self-end sm:self-auto">
              {feedback.needsGoogleLink && isAdmin && (
                <button
                  type="button"
                  onClick={handleLinkGoogleAndPublish}
                  disabled={isLinkingGoogle}
                  className="px-3.5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-extrabold cursor-pointer flex items-center gap-1.5"
                >
                  <ShieldCheck className="w-3.5 h-3.5" />
                  <span>{isLinkingGoogle ? 'جاري الربط...' : 'ربط Google ونشر الآن'}</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => setFeedback(null)}
                className="text-slate-500 hover:text-slate-800 cursor-pointer p-1"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>
        )}

        {/* Admin: Add New Category Drawer */}
        {isAdmin && showAddCategory && (
          <form
            onSubmit={handleAddCategory}
            className="bg-white border border-sky-200 rounded-2xl p-5 shadow-xs space-y-3"
          >
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-black text-slate-900">إنشاء قسم فيديوهات جديد</h2>
              <button
                type="button"
                onClick={() => setShowAddCategory(false)}
                className="text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="flex flex-col sm:flex-row gap-3">
              <input
                type="text"
                value={newCategoryName}
                onChange={(e) => setNewCategoryName(e.target.value)}
                placeholder="مثال: استراتيجيات القنص السريع"
                className="flex-1 px-4 py-2.5 rounded-xl border border-slate-300 bg-slate-50 focus:bg-white focus:border-sky-500 outline-none text-sm font-bold"
              />
              <button
                type="submit"
                disabled={isSavingCategory}
                className="min-h-[44px] px-6 py-2.5 rounded-xl bg-sky-600 hover:bg-sky-500 disabled:opacity-60 text-white text-sm font-extrabold cursor-pointer flex items-center justify-center gap-2 shrink-0"
              >
                {isSavingCategory ? <Loader2 className="w-4 h-4 animate-spin" /> : <Plus className="w-4 h-4" />}
                <span>حفظ القسم</span>
              </button>
            </div>
          </form>
        )}

        {/* Admin: Add New Video Form */}
        {isAdmin && showAddVideoForm && (
          <form
            onSubmit={handleAddVideo}
            className="bg-white border border-emerald-200 rounded-2xl p-5 sm:p-6 shadow-sm space-y-4"
          >
            <div className="flex items-center justify-between">
              <div>
                <h2 className="text-base font-black text-slate-900">إضافة فيديو شرح جديد</h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  يدعم روابط YouTube و TikTok ويُضاف فوراً للموقع مع تفعيل المشاهدات والإعجاب والمشاركة
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowAddVideoForm(false)}
                className="text-slate-400 hover:text-slate-700 cursor-pointer p-1"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <label className="block text-xs font-extrabold text-slate-700">عنوان الفيديو *</label>
                <input
                  type="text"
                  required
                  value={videoTitle}
                  onChange={(e) => setVideoTitle(e.target.value)}
                  placeholder="مثال: شرح تشغيل روبوت ابوسليم 10 ثواني خطوة بخطوة"
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 bg-slate-50 focus:bg-white focus:border-emerald-500 outline-none text-sm font-bold"
                />
              </div>

              <div className="space-y-1.5">
                <label className="block text-xs font-extrabold text-slate-700">القسم *</label>
                <select
                  value={videoCategoryId}
                  onChange={(e) => setVideoCategoryId(e.target.value)}
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 bg-slate-50 focus:bg-white focus:border-emerald-500 outline-none text-sm font-bold"
                >
                  {store.categories.map((cat) => (
                    <option key={cat.id} value={cat.id}>
                      {cat.name}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <label className="block text-xs font-extrabold text-slate-700">
                  رابط الفيديو (YouTube أو TikTok) *
                </label>
                {videoUrl.trim() && (
                  <span
                    className={`text-[11px] font-extrabold ${
                      parsedPreviewUrl ? 'text-emerald-700' : 'text-amber-700'
                    }`}
                  >
                    {parsedPreviewUrl
                      ? parsedPreviewUrl.platform === 'youtube'
                        ? 'تم التعرف على YouTube ✓'
                        : 'تم التعرف على TikTok ✓'
                      : 'سيتم فحص الرابط على الخادم عند النشر'}
                  </span>
                )}
              </div>
              <input
                type="url"
                required
                dir="ltr"
                value={videoUrl}
                onChange={(e) => setVideoUrl(e.target.value)}
                placeholder="https://www.youtube.com/watch?v=...  أو  https://www.tiktok.com/@user/video/..."
                className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 bg-slate-50 focus:bg-white focus:border-emerald-500 outline-none text-sm font-mono text-left"
              />
            </div>

            <div className="space-y-1.5">
              <label className="block text-xs font-extrabold text-slate-700">وصف مختصر (اختياري)</label>
              <input
                type="text"
                value={videoDesc}
                onChange={(e) => setVideoDesc(e.target.value)}
                placeholder="نبذة سريعة عما يتناوله هذا الفيديو..."
                className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 bg-slate-50 focus:bg-white focus:border-emerald-500 outline-none text-sm"
              />
            </div>

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setShowAddVideoForm(false)}
                className="px-4 py-2.5 rounded-xl border border-slate-300 text-slate-700 text-xs sm:text-sm font-bold cursor-pointer hover:bg-slate-50"
              >
                إلغاء
              </button>
              <button
                type="submit"
                disabled={isSavingVideo}
                className="min-h-[44px] px-6 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-60 text-white text-xs sm:text-sm font-extrabold cursor-pointer flex items-center gap-2 shadow-xs"
              >
                {isSavingVideo ? <Loader2 className="w-4 h-4 animate-spin" /> : <Plus className="w-4 h-4" />}
                <span>نشر الفيديو فوراً</span>
              </button>
            </div>
          </form>
        )}

        {/* Categories Navigation Strip */}
        <div className="bg-white border border-slate-200 rounded-2xl p-3 shadow-xs">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setSelectedCategoryId('all')}
              className={`min-h-[40px] px-4 py-2 rounded-xl text-xs sm:text-sm font-extrabold transition-colors cursor-pointer flex items-center gap-2 ${
                selectedCategoryId === 'all'
                  ? 'bg-slate-900 text-white shadow-xs'
                  : 'bg-slate-100 hover:bg-slate-200 text-slate-700'
              }`}
            >
              <span>الكل</span>
              <span className="font-mono text-[11px] opacity-80 tabular-nums">
                ({store.videos.length})
              </span>
            </button>

            {store.categories.map((cat) => {
              const count = categoryCounts.get(cat.id) || 0;
              const isSelected = selectedCategoryId === cat.id;
              return (
                <div key={cat.id} className="inline-flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => setSelectedCategoryId(cat.id)}
                    className={`min-h-[40px] px-4 py-2 rounded-xl text-xs sm:text-sm font-extrabold transition-colors cursor-pointer flex items-center gap-2 ${
                      isSelected
                        ? 'bg-emerald-600 text-white shadow-xs'
                        : 'bg-slate-100 hover:bg-slate-200 text-slate-700'
                    }`}
                  >
                    <span>{cat.name}</span>
                    <span className="font-mono text-[11px] opacity-85 tabular-nums">({count})</span>
                  </button>
                  {isAdmin && store.categories.length > 1 && (
                    <button
                      type="button"
                      onClick={() => handleDeleteCategory(cat.id)}
                      title={confirmDeleteCatId === cat.id ? 'انقر مرة أخرى لتأكيد حذف القسم' : 'حذف القسم'}
                      className={`p-2 rounded-lg text-xs font-bold cursor-pointer transition-colors ${
                        confirmDeleteCatId === cat.id
                          ? 'bg-rose-600 text-white'
                          : 'text-slate-400 hover:text-rose-600 hover:bg-rose-50'
                      }`}
                    >
                      {confirmDeleteCatId === cat.id ? 'تأكيد' : <Trash2 className="w-3.5 h-3.5" />}
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        </div>

        {/* Videos Grid */}
        {isLoading ? (
          <div className="bg-white border border-slate-200 rounded-2xl p-14 text-center text-slate-500 flex flex-col items-center gap-3">
            <Loader2 className="w-7 h-7 animate-spin text-emerald-600" />
            <span className="text-sm font-bold">جاري تحميل الفيديوهات والشروحات...</span>
          </div>
        ) : filteredVideos.length === 0 ? (
          <div className="bg-white border border-slate-200 rounded-2xl p-12 text-center space-y-3">
            <div className="w-14 h-14 rounded-2xl bg-slate-100 text-slate-500 flex items-center justify-center mx-auto">
              <Video className="w-7 h-7" />
            </div>
            <h3 className="text-lg font-black text-slate-900">لا توجد فيديوهات في هذا القسم حالياً</h3>
            <p className="text-sm text-slate-500 max-w-md mx-auto">
              {isAdmin
                ? 'اضغط على "إضافة فيديو (يوتيوب / تيك توك)" بالأعلى لإضافة أول فيديو شرح في هذا القسم فوراً.'
                : 'سيتم نشر الفيديوهات والشروحات هنا فور إضافتها من إدارة المنصة.'}
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
            {filteredVideos.map((video) => {
              const isPlaying = playingVideoIds.has(video.id);
              const isLiked = likedIds.has(video.id);
              const catLabel = categoryNameMap.get(video.categoryId) || 'شروحات';
              const isTikTok = video.platform === 'tiktok';

              return (
                <article
                  key={video.id}
                  className={`bg-white border rounded-2xl overflow-hidden shadow-xs flex flex-col justify-between transition-all ${
                    initialVideoId === video.id
                      ? 'border-emerald-500 ring-2 ring-emerald-500/20'
                      : 'border-slate-200 hover:border-slate-300'
                  }`}
                >
                  {/* Video Embed / Poster Box */}
                  <div>
                    <div
                      className={`relative w-full bg-slate-950 overflow-hidden ${
                        isTikTok && isPlaying ? 'h-[440px]' : 'aspect-video'
                      }`}
                    >
                      {isPlaying && video.embedUrl ? (
                        <iframe
                          src={
                            video.platform === 'youtube'
                              ? `${video.embedUrl}${video.embedUrl.includes('?') ? '&' : '?'}autoplay=1`
                              : video.embedUrl
                          }
                          title={video.title}
                          className="w-full h-full border-0"
                          allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
                          allowFullScreen
                        />
                      ) : (
                        <button
                          type="button"
                          onClick={() => handlePlayVideo(video)}
                          className="w-full h-full relative group cursor-pointer flex items-center justify-center text-white"
                          aria-label={`تشغيل ${video.title}`}
                        >
                          {video.thumbnailUrl ? (
                            <img
                              src={video.thumbnailUrl}
                              alt={video.title}
                              className="w-full h-full object-cover opacity-85 group-hover:opacity-95 group-hover:scale-103 transition-all duration-300"
                              loading="lazy"
                            />
                          ) : (
                            <div className="w-full h-full bg-gradient-to-br from-slate-900 via-slate-800 to-slate-950 flex flex-col items-center justify-center gap-2 px-4">
                              <span className="text-xs font-mono uppercase tracking-wider text-sky-300 font-bold">
                                {isTikTok ? 'TikTok Video' : 'YouTube Video'}
                              </span>
                              <span className="text-sm font-extrabold text-slate-200 line-clamp-2 text-center">
                                {video.title}
                              </span>
                            </div>
                          )}
                          <div className="absolute inset-0 bg-slate-950/30 group-hover:bg-slate-950/15 transition-colors flex items-center justify-center">
                            <span className="w-14 h-14 rounded-full bg-emerald-600 group-hover:bg-emerald-500 text-white shadow-lg flex items-center justify-center transition-transform group-hover:scale-110">
                              <Play className="w-6 h-6 fill-white translate-x-[-1px]" />
                            </span>
                          </div>
                        </button>
                      )}
                    </div>

                    {/* Video Info */}
                    <div className="p-4 sm:p-5 space-y-2">
                      <div className="flex items-center justify-between gap-2 text-[11px] font-bold text-slate-500">
                        <span className="text-emerald-700 truncate">{catLabel}</span>
                        <span className="font-mono uppercase text-slate-400 shrink-0">
                          {isTikTok ? 'TikTok' : 'YouTube'}
                        </span>
                      </div>
                      <h3 className="text-base font-black text-slate-900 leading-snug line-clamp-2">
                        {video.title}
                      </h3>
                      {video.description && (
                        <p className="text-xs text-slate-600 leading-relaxed line-clamp-2">
                          {video.description}
                        </p>
                      )}
                    </div>
                  </div>

                  {/* Interactive Footer: Views, Heart Like, Share, Source/Delete */}
                  <div className="px-4 sm:px-5 py-3 border-t border-slate-100 bg-slate-50/70 flex items-center justify-between gap-2">
                    <div className="flex items-center gap-3 sm:gap-4">
                      {/* Views */}
                      <div
                        className="flex items-center gap-1.5 text-xs font-extrabold text-slate-600 tabular-nums"
                        title="عدد المشاهدات"
                      >
                        <Eye className="w-4 h-4 text-slate-500" />
                        <span>{video.viewsCount.toLocaleString('en-US')}</span>
                      </div>

                      {/* Heart Like */}
                      <button
                        type="button"
                        onClick={() => handleToggleLike(video)}
                        className={`min-h-[36px] px-2.5 py-1 rounded-lg border text-xs font-extrabold flex items-center gap-1.5 cursor-pointer transition-colors tabular-nums ${
                          isLiked
                            ? 'bg-rose-50 border-rose-200 text-rose-600'
                            : 'bg-white border-slate-200 text-slate-600 hover:border-rose-200 hover:text-rose-600'
                        }`}
                        title="إعجاب بالفيديو"
                      >
                        <Heart className={`w-4 h-4 ${isLiked ? 'fill-rose-500 text-rose-500' : ''}`} />
                        <span>{video.likesCount.toLocaleString('en-US')}</span>
                      </button>

                      {/* Share */}
                      <button
                        type="button"
                        onClick={() => handleShareVideo(video)}
                        className={`min-h-[36px] px-2.5 py-1 rounded-lg border text-xs font-extrabold flex items-center gap-1.5 cursor-pointer transition-colors tabular-nums ${
                          copiedShareId === video.id
                            ? 'bg-emerald-50 border-emerald-200 text-emerald-700'
                            : 'bg-white border-slate-200 text-slate-600 hover:border-sky-200 hover:text-sky-700'
                        }`}
                        title="مشاركة الفيديو"
                      >
                        {copiedShareId === video.id ? (
                          <>
                            <Check className="w-3.5 h-3.5 text-emerald-600" />
                            <span>تم النسخ</span>
                          </>
                        ) : (
                          <>
                            <Share2 className="w-3.5 h-3.5" />
                            <span>{video.sharesCount > 0 ? video.sharesCount.toLocaleString('en-US') : 'مشاركة'}</span>
                          </>
                        )}
                      </button>
                    </div>

                    <div className="flex items-center gap-1.5">
                      <a
                        href={video.originalUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        title="فتح في منصة الفيديو"
                        className="p-2 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-200/60 transition-colors"
                      >
                        <ExternalLink className="w-4 h-4" />
                      </a>

                      {isAdmin && (
                        <button
                          type="button"
                          onClick={() => handleDeleteVideo(video.id)}
                          title={confirmDeleteVideoId === video.id ? 'انقر للتأكيد' : 'حذف الفيديو'}
                          className={`px-2 py-1.5 rounded-lg text-xs font-bold cursor-pointer transition-colors ${
                            confirmDeleteVideoId === video.id
                              ? 'bg-rose-600 text-white'
                              : 'text-slate-400 hover:text-rose-600 hover:bg-rose-50'
                          }`}
                        >
                          {confirmDeleteVideoId === video.id ? 'تأكيد الحذف' : <Trash2 className="w-4 h-4" />}
                        </button>
                      )}
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};
