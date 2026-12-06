import { expect, it, vi } from 'vitest'
import Module from 'node:module'

it('suggests the queued chapter instead of the library latest for a side-by-side install', async () => {
  const handlers = new Map()
  const download = {
    id: 1,
    title: 'Forbidden Thoughts',
    recordId: 41,
    version: 'Chapter 1 v0.4.5',
    buildLabel: 'Chapter 1 v0.4.5',
    fileName: 'ForbiddenThoughts-v0.4.5.zip',
    onComplete: 'add',
  }
  const getDownload = vi.fn().mockResolvedValue(download)
  const getGame = vi.fn().mockResolvedValue({
    latestVersion: 'Ch.2 Up.7',
    selected_version_id: 7,
    versions: [{ version_id: 7, version: 'Ch.2 Up.7', isInstalled: true, game_path: 'D:/library/ch2' }],
  })
  const originalLoad = Module._load
  Module._load = function (request, ...args) {
    if (request === 'electron') {
      return { ipcMain: { handle: (channel, handler) => handlers.set(channel, handler) }, BrowserWindow: { getAllWindows: () => [] } }
    }
    if (request === '../db/downloads') return { getDownload, configureArt: () => {}, listDownloads: async () => [] }
    if (request === '../db/versions') return { getGame }
    if (request === '../downloads/downloadManager') return { configure: () => {}, start: async () => {} }
    return originalLoad.call(this, request, ...args)
  }
  try {
    const registerDownloadsHandlers = require('../electron/ipc/downloads.js')
    registerDownloadsHandlers({})
    const suggestion = await handlers.get('downloads-suggest-version')({}, { id: 1 })
    expect(suggestion).toMatchObject({
      ok: true,
      version: 'Chapter 1 v0.4.5',
      source: 'build',
      mismatch: false,
      selectedVersionId: 7,
      versions: [{ versionId: 7, version: 'Ch.2 Up.7', installed: true }],
    })

    getDownload.mockResolvedValueOnce({ ...download, fileName: 'ForbiddenThoughts-Chapter-2-v0.4.5.zip' })
    const differentChapter = await handlers.get('downloads-suggest-version')({}, { id: 1 })
    expect(differentChapter).toMatchObject({
      version: 'Chapter 1 v0.4.5', source: 'build', fileVersion: 'v0.4.5', mismatch: true,
    })

    getDownload.mockResolvedValueOnce({ ...download, fileName: 'ForbiddenThoughts-v0.4.4.zip' })
    const olderFile = await handlers.get('downloads-suggest-version')({}, { id: 1 })
    expect(olderFile).toMatchObject({
      version: 'Chapter 1 v0.4.5', source: 'build', fileVersion: 'v0.4.4', mismatch: true,
    })

    getDownload.mockResolvedValueOnce({
      recordId: 41, version: 'Ch.2 Up.6', fileName: 'ForbiddenThoughts.zip', onComplete: 'replace',
    })
    const update = await handlers.get('downloads-suggest-version')({}, { id: 1 })
    expect(update).toMatchObject({ ok: true, version: 'Ch.2 Up.7', source: 'catalog' })
  } finally {
    Module._load = originalLoad
  }
})
