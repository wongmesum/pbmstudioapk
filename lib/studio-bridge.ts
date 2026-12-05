// The token is kept in a main-frame closure, not exposed as a global value.
export function buildStudioDownloadBridge(token: string): string {
  return String.raw`
(function () {
  if (window !== window.top || window.__studioAndroidBridge) return true;
  window.__studioAndroidBridge = true;
  const token = ${JSON.stringify(token)};
  let busy = false;
  function message(payload) {
    window.ReactNativeWebView.postMessage(JSON.stringify(Object.assign({}, payload, {token: token})));
  }
  window.__studioDownloadAcknowledged = function () { busy = false; };
  async function exportFile(url, filename) {
    if (busy) {
      message({type: 'download-busy', message: 'Ekspor lain sedang diproses. Ekspor massal belum didukung; ulangi berkas lainnya satu per satu.'});
      return;
    }
    busy = true;
    const controller = new AbortController();
    const timeout = setTimeout(function () { controller.abort(); }, 45000);
    try {
      message({type: 'download-start'});
      const response = await fetch(url, {credentials: 'include', signal: controller.signal});
      if (!response.ok) throw new Error('Unduhan gagal: HTTP ' + response.status);
      const limit = 32 * 1024 * 1024;
      if (Number(response.headers.get('content-length')) > limit) throw new Error('Berkas lebih dari 32 MB. Ekspor melalui browser untuk berkas besar.');
      if (!response.body || !response.body.getReader) throw new Error('WebView belum mendukung unduhan bertahap. Perbarui Android System WebView atau gunakan browser.');
      const reader = response.body.getReader();
      const chunks = [];
      let size = 0;
      while (true) {
        const part = await reader.read();
        if (part.done) break;
        size += part.value.byteLength;
        if (size > limit) {
          await reader.cancel();
          controller.abort();
          throw new Error('Berkas lebih dari 32 MB. Ekspor melalui browser untuk berkas besar.');
        }
        chunks.push(part.value);
      }
      const blob = new Blob(chunks, {type: response.headers.get('content-type') || 'application/octet-stream'});
      const base64 = await new Promise(function (resolve, reject) {
        const fileReader = new FileReader();
        fileReader.onload = function () { resolve(String(fileReader.result).split(',')[1]); };
        fileReader.onerror = function () { reject(new Error('Berkas tidak dapat dibaca.')); };
        fileReader.readAsDataURL(blob);
      });
      message({type: 'download', filename: filename || 'hasil-studio.bin', mime: blob.type, base64: base64});
      // Stay busy until native save/cancel finishes; never buffer simultaneous base64 exports.
    } catch (error) {
      busy = false;
      message({type: 'download-error', message: error.name === 'AbortError' ? 'Unduhan melewati batas waktu. Coba lagi.' : String(error.message || error)});
    } finally { clearTimeout(timeout); }
  }
  window.__studioExportFile = exportFile;
  function isDownload(anchor) {
    return anchor && anchor.href && (anchor.hasAttribute('download') || anchor.href.startsWith('blob:') || anchor.href.startsWith('data:'));
  }
  document.addEventListener('click', function (event) {
    const anchor = event.target && event.target.closest ? event.target.closest('a') : null;
    if (!isDownload(anchor)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    exportFile(anchor.href, anchor.getAttribute('download'));
  }, true);
  // Studio exports also use detached anchors. Those clicks never reach document.
  if (typeof HTMLAnchorElement !== 'undefined') {
    const originalClick = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function () {
      if (isDownload(this)) { exportFile(this.href, this.getAttribute('download')); return; }
      return originalClick.call(this);
    };
  }
  const originalOpen = window.open;
  window.open = function (url, target, features) {
    if (typeof url === 'string' && (url.startsWith('blob:') || url.startsWith('data:'))) { exportFile(url, 'hasil-studio.bin'); return null; }
    return originalOpen.call(window, url, target, features);
  };
  return true;
})();
true;
`;
}
