// SafeImage can replace missing images with a placeholder div. Use the loaded
// element's actual URL so a placeholder or a failed candidate gets no menu.
export function getContextImageSrc(image) {
  if (image?.tagName !== 'IMG' || !image.complete || image.naturalWidth === 0) return ''
  return image.currentSrc || image.src
}

// Keep the source on each action because the game card's preview can cycle
// before the user selects an item.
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
