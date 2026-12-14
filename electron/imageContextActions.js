'use strict'

const { clipboard, nativeImage, shell } = require('electron')
const fs = require('node:fs/promises')
const path = require('node:path')

const IMAGE_COPY_ACCEPT = 'image/*'
const MAX_IMAGE_BYTES = 64 * 1024 * 1024
const IMAGE_EXTENSION = /\.(?:webp|png|jpe?g|jfif|gif|bmp|avif|svg|ico)$/i

// The shell sees a native path, so keep the same asset and access boundaries
// as atlas-media even when a stored path runs through a link or junction.
async function resolveImagePath(url, ctx) {
  const decoded = decodeURIComponent(url.pathname.replace(/^\/+/, ''))
  const base = path.resolve(ctx.getAssetBasePath())
  const relative = path.relative(base, decoded)
  if (!path.isAbsolute(decoded) || !IMAGE_EXTENSION.test(relative) ||
      relative.startsWith('..' + path.sep) || path.isAbsolute(relative) ||
      (process.platform === 'win32' && relative.includes(':'))) {
    throw new Error('This image is outside the Atlas media folder.')
  }

  const [realBase, realFile] = await Promise.all([fs.realpath(base), fs.realpath(decoded)])
  const realRelative = path.relative(realBase, realFile)
  if (!realRelative || realRelative === '..' || realRelative.startsWith('..' + path.sep) ||
      path.isAbsolute(realRelative) || !IMAGE_EXTENSION.test(realRelative)) {
    throw new Error('This image is outside the Atlas media folder.')
  }
  if (!await ctx.isLocalMediaAllowed(relative) ||
      (realRelative !== relative && !await ctx.isLocalMediaAllowed(realRelative))) {
    throw new Error('This image is no longer available.')
  }
  return path.resolve(decoded)
}

// A streamed preview can be behind the forum session or a CDN cache. Use the
// requesting window's session to keep those headers and redirects consistent.
async function readWebImage(url, sender) {
  const response = await sender.session.fetch(url.href, {
    credentials: 'include',
    headers: { Accept: IMAGE_COPY_ACCEPT },
    signal: AbortSignal.timeout(20_000),
  })
  if (!response.ok || !response.body) {
    await response.body?.cancel()
    throw new Error('The image could not be loaded from the web.')
  }

  const chunks = []
  let length = 0
  for await (const chunk of response.body) {
    length += chunk.byteLength
    if (length > MAX_IMAGE_BYTES) throw new Error('The image exceeds the 64 MB clipboard limit.')
    chunks.push(chunk)
  }
  return Buffer.concat(chunks, length)
}

// Snapshot the source when the menu opens so moving the mouse away from a
// cycling banner cannot change which image is copied or revealed.
async function handleImageContextAction({ operation, src }, sender, ctx, openInBrowser) {
  const url = new URL(src)
  const remote = (url.protocol === 'https:' || url.protocol === 'http:') && !url.username && !url.password
  const local = url.protocol === 'atlas-media:' && url.host === 'local' && !url.username && !url.password
  if (!remote && !local) throw new Error('This image source is unavailable.')

  const imagePath = local ? await resolveImagePath(url, ctx) : null
  const file = local ? await fs.stat(imagePath) : null
  if (file && !file.isFile()) throw new Error('The image file does not exist.')

  if (operation === 'copyLocation') {
    clipboard.writeText(imagePath || url.href)
  } else if (operation === 'reveal' && local) {
    shell.showItemInFolder(imagePath)
  } else if (operation === 'openInBrowser' && remote) {
    await openInBrowser(url.href)
  } else if (operation === 'copyImage') {
    if (file?.size > MAX_IMAGE_BYTES) throw new Error('The image exceeds the 64 MB clipboard limit.')
    const bytes = local ? await fs.readFile(imagePath) : await readWebImage(url, sender)
    // Electron expects PNG/JPEG bitmap data. Atlas stores WebP and may stream
    // animated art, so convert the first frame before writing to the clipboard.
    const png = await require('sharp')(bytes, { limitInputPixels: 40_000_000 }).rotate().png().toBuffer()
    const image = nativeImage.createFromBuffer(png)
    if (image.isEmpty()) throw new Error('The image could not be copied.')
    clipboard.writeImage(image)
  } else {
    throw new Error('This action is unavailable for the image source.')
  }
}

module.exports = { IMAGE_COPY_ACCEPT, handleImageContextAction }
