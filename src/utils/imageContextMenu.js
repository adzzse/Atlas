// SafeImage can replace missing images with a placeholder div. Use the loaded
// element's actual URL so a placeholder or a failed candidate gets no menu.
export function getContextImageSrc(image) {
  if (image?.tagName !== 'IMG' || !image.complete || image.naturalWidth === 0) return ''
  return image.currentSrc || image.src
}

// Both the native menu and the game card's themed menu use the same action
// payloads. Keep the source on each item because cards can cycle preview art.
export function buildImageContextMenu(src) {
  const local = /^atlas-media:\/\/local\//i.test(src)
  const remote = /^https?:\/\//i.test(src)
  if (!local && !remote) return []
  return [
    ['Copy Image', 'copyImage'],
    [local ? 'Copy File Path' : 'Copy Image URL', 'copyLocation'],
    local ? ['Show in Folder', 'reveal'] : ['Open Image in Browser', 'openInBrowser'],
  ].map(([label, operation]) => ({ label, data: { action: 'imageContext', operation, src } }))
}

// Detail views already have a native menu bridge in both Atlas windows.
export function openImageContextMenu(event) {
  const items = buildImageContextMenu(getContextImageSrc(event.currentTarget))
  if (!items.length || !window.electronAPI?.showContextMenu) return
  event.preventDefault()
  event.stopPropagation()
  window.electronAPI.showContextMenu(items).catch((error) => console.error('Image menu failed:', error))
}
