const sessionPath =
  location.protocol === 'http:' &&
  location.hostname === '127.0.0.1' &&
  /^\/session\/[0-9a-f]{32}$/.test(location.pathname)
    ? location.pathname
    : null;

export const isDesktop = Boolean(sessionPath);

async function nativeRequest(action, options = {}) {
  if (!sessionPath) throw new Error('The Windows folder service is unavailable.');
  const method = options.method || 'GET';
  const response = await fetch(sessionPath + '/' + action, {
    ...options,
    headers: {
      ...(method !== 'GET' ? { 'X-TSprite-Request': '1' } : {}),
      ...options.headers,
    },
    cache: 'no-store',
  });
  if (!response.ok) {
    const payload = await response.json().catch(() => ({}));
    throw new Error(payload.error || `Folder service failed (${response.status}).`);
  }
  return response.status === 204 ? null : response.json();
}

export function getNativeFolder() {
  return nativeRequest('folder');
}
export function chooseNativeFolder() {
  return nativeRequest('folder', { method: 'POST' });
}
export async function saveNativeOutput(blob, filename) {
  await nativeRequest(`save?name=${encodeURIComponent(filename)}`, { method: 'POST', body: blob });
  return 'folder';
}
export function keepDesktopAlive(onError) {
  if (!sessionPath) return;
  let reported = false;
  const ping = async () => {
    try {
      await nativeRequest('ping', { method: 'POST' });
    } catch {
      if (!reported) onError('Desktop connection lost. Reopen TSprite.');
      reported = true;
    }
  };
  ping();
  setInterval(ping, 10_000);
}
