/* Service Worker — مكتبة محاكيات الفيزياء والعلوم */
const CACHE_NAME = 'physics-hub-v3';
const CORE_ASSETS = [
  './',
  './index.html',
  './lessons.json',
  './manifest.json',
  './icon.svg'
];

function isLocalLessonUrl(rawUrl) {
  const value = String(rawUrl || '').trim();
  if (!value) return false;
  const lower = value.toLowerCase();
  return !(
    lower.startsWith('http://') ||
    lower.startsWith('https://') ||
    lower.startsWith('//') ||
    lower.startsWith('javascript:') ||
    lower.startsWith('data:')
  );
}

function resolveLocalHref(rawUrl) {
  try {
    const resolved = new URL(rawUrl, self.registration.scope);
    if (resolved.origin !== self.location.origin) return null;
    return resolved.href;
  } catch (e) {
    return null;
  }
}

async function cacheLocalUrlList(cache, urls) {
  const uniqueHrefs = Array.from(
    new Set(
      urls
        .filter(isLocalLessonUrl)
        .map(resolveLocalHref)
        .filter(Boolean)
    )
  );

  await Promise.allSettled(
    uniqueHrefs.map(async (href) => {
      const existing = await cache.match(href);
      if (existing) return;
      const response = await fetch(href, { cache: 'reload' });
      if (response && response.status === 200) {
        await cache.put(href, response.clone());
      }
    })
  );
}

async function cacheLessonsFromJson(cache) {
  try {
    const res = await fetch('./lessons.json', { cache: 'reload' });
    if (!res || !res.ok) return;
    await cache.put('./lessons.json', res.clone());
    const data = await res.json();
    const list = Array.isArray(data) ? data : (Array.isArray(data.lessons) ? data.lessons : []);
    const urls = list.map((item) => item && item.url).filter(Boolean);
    await cacheLocalUrlList(cache, urls);
  } catch (e) {
    // في حال عدم توفر الإنترنت أو خطأ في الملف، يتجاوز التطبيق بصمت
  }
}

async function fetchWithTimeout(request, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(request, { signal: controller.signal });
    clearTimeout(timer);
    return response;
  } catch (err) {
    clearTimeout(timer);
    throw err;
  }
}

/* التثبيت: حفظ الواجهة الأساسية وكل المحاكيات المذكورة في lessons.json */
self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);
    await Promise.allSettled(
      CORE_ASSETS.map(async (asset) => {
        const res = await fetch(asset, { cache: 'reload' });
        if (res && res.status === 200) {
          await cache.put(asset, res.clone());
        }
      })
    );
    await cacheLessonsFromJson(cache);
    await self.skipWaiting();
  })());
});

/* التفعيل: حذف النسخ القديمة من الكاش */
self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(
      keys
        .filter((key) => key !== CACHE_NAME)
        .map((key) => caches.delete(key))
    );
    await self.clients.claim();
  })());
});

/* استقبال قائمة الدروس الجديدة من index.html لتخزينها أوفلاين تلقائياً */
self.addEventListener('message', (event) => {
  if (!event.data || event.data.type !== 'CACHE_URLS' || !Array.isArray(event.data.urls)) {
    return;
  }
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);
    await cacheLocalUrlList(cache, event.data.urls);
  })());
});

/* جلب الملفات: الشبكة أولاً مع مهلة قصيرة ثم الرجوع الفوري للنسخة المحفوظة */
self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  let url;
  try {
    url = new URL(request.url);
  } catch (e) {
    return;
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') return;

  // حفظ خط Amiri من Google Fonts للعمل أوفلاين بعد أول زيارة بالإنترنت
  if (url.hostname === 'fonts.googleapis.com' || url.hostname === 'fonts.gstatic.com') {
    event.respondWith((async () => {
      const cache = await caches.open(CACHE_NAME);
      const cached = await cache.match(request);
      if (cached) return cached;
      try {
        const network = await fetch(request);
        if (network && (network.ok || network.type === 'opaque')) {
          await cache.put(request, network.clone());
        }
        return network;
      } catch (e) {
        return new Response('', { status: 504 });
      }
    })());
    return;
  }

  // عدم اعتراض الروابط الخارجية الأخرى مثل PhET
  if (url.origin !== self.location.origin) return;

  // استراتيجية الشبكة أولاً (بمهلة 2.5 ثانية) للملفات المحلية لضمان ظهور التحديثات عند توفر الإنترنت والعمل أوفلاين عند انقطاعه
  event.respondWith((async () => {
    const cache = await caches.open(CACHE_NAME);
    try {
      const network = await fetchWithTimeout(request, 2500);
      if (network && network.status === 200) {
        await cache.put(request, network.clone());
      }
      return network;
    } catch (err) {
      const cached = await cache.match(request, { ignoreSearch: true });
      if (cached) return cached;

      if (request.mode === 'navigate') {
        const fallback = (await cache.match('./index.html')) || (await cache.match('./'));
        if (fallback) return fallback;
      }

      return new Response('هذا الملف غير محفوظ للعمل بدون إنترنت بعد.', {
        status: 503,
        headers: { 'Content-Type': 'text/plain; charset=utf-8' }
      });
    }
  })());
});
