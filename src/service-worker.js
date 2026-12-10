/* eslint-disable no-restricted-globals */

const CACHE_NAME = 'asi-wallet-static-' + self.__SW_BUILD_ID;
const urlsToCache = self.__SW_PRECACHE_URLS;

const precacheUrls = new Set(urlsToCache.map(path => new URL(path, self.registration.scope).href));

// Install event - cache resources
self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then(cache => {
        console.log('Opened cache');
        return cache.addAll(urlsToCache);
      })
      .then(() => self.skipWaiting())
  );
});

// Activate event - clean old caches
self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys().then(cacheNames => {
      return Promise.all(
        cacheNames.map(cacheName => {
          if (cacheName.startsWith('asi-wallet-') && cacheName !== CACHE_NAME) {
            console.log('Deleting old cache:', cacheName);
            return caches.delete(cacheName);
          }
        })
      );
    }).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', event => {
  // Skip cross-origin requests
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || url.origin !== self.location.origin ||
      (event.request.mode !== 'navigate' && !precacheUrls.has(url.href) &&
       !url.pathname.startsWith(new URL('assets/', self.registration.scope).pathname))) {
    return;
  }

  if (event.request.mode === 'navigate') {
    event.respondWith(
      fetch(event.request, { cache: 'no-cache' }).catch(async () => {
        const fallback = await caches.match(self.registration.scope, { cacheName: CACHE_NAME });
        return fallback || Response.error();
      })
    );
    return;
  }

  event.respondWith(
    caches.match(event.request)
      .then(response => {
        // Cache hit - return response
        if (response) {
          return response;
        }

        // Clone the request
        const fetchRequest = event.request.clone();

        return fetch(fetchRequest).then(response => {
          // Check if valid response
          if (!response || response.status !== 200 || response.type !== 'basic') {
            return response;
          }

          // Clone the response
          const responseToCache = response.clone();

          caches.open(CACHE_NAME)
            .then(cache => {
              cache.put(event.request, responseToCache);
            });

          return response;
        });
      })
  );
});

// Background sync for queued transactions
self.addEventListener('sync', event => {
  if (event.tag === 'sync-transactions') {
    event.waitUntil(syncTransactions());
  }
});

async function syncTransactions() {
  // Get queued transactions from IndexedDB
  const db = await openDB();
  const tx = db.transaction('queued_transactions', 'readonly');
  const store = tx.objectStore('queued_transactions');
  const transactions = await store.getAll();

  for (const transaction of transactions) {
    try {
      // Attempt to send the transaction
      const response = await fetch(transaction.url, {
        method: 'POST',
        headers: transaction.headers,
        body: JSON.stringify(transaction.data)
      });

      if (response.ok) {
        // Remove from queue if successful
        const deleteTx = db.transaction('queued_transactions', 'readwrite');
        await deleteTx.objectStore('queued_transactions').delete(transaction.id);
      }
    } catch (error) {
      console.error('Failed to sync transaction:', error);
    }
  }
}

// Helper function to open IndexedDB
function openDB() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('ASIWalletDB', 1);
    
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result);
    
    request.onupgradeneeded = event => {
      const db = event.target.result;
      if (!db.objectStoreNames.contains('queued_transactions')) {
        db.createObjectStore('queued_transactions', { keyPath: 'id' });
      }
    };
  });
}
