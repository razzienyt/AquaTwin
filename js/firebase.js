
const FIREBASE_URL =
  'https://digital-twin-camp-1-bridge-default-rtdb.asia-southeast1.firebasedatabase.app/camp1/latest.json';

let pollTimer = null;
let lastUpdatedAt = null;

export async function readFirebase() {
  const response = await fetch(FIREBASE_URL, {
    cache: 'no-store'
  });

  if (!response.ok) {
    throw new Error(`Firebase HTTP error: ${response.status}`);
  }

  const data = await response.json();

  if (!data || typeof data !== 'object') {
    throw new Error('Firebase returned no valid reading.');
  }

  return data;
}

export function startFirebasePolling(onReading, interval = 3000) {
  stopFirebasePolling();

  const poll = async () => {
    try {
      const data = await readFirebase();

      if (data.updatedAt == null) {
        throw new Error('Firebase reading has no updatedAt timestamp.');
      }

      if (data.updatedAt === lastUpdatedAt) return;

      lastUpdatedAt = data.updatedAt;
      onReading(data);

    } catch (error) {
      console.error('Firebase polling error:', error);
    }
  };

  poll();
  pollTimer = setInterval(poll, interval);
}

export function stopFirebasePolling() {
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
}
