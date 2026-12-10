import { describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { runInNewContext } from 'node:vm'

const { applyMediaSources } = require('../electron/db/mediaSources')

describe('downloaded banner preference', () => {
  it('keeps a downloaded banner ahead of its web fallback in download mode', () => {
    const localBanner = 'C:/Atlas/data/images/1/banner_f95_mc.webp'
    const remoteBanner = 'https://attachments.f95zone.to/agent17/banner.jpg'

    const game = applyMediaSources(
      {
        banner_url: localBanner,
        banner_source: 'download',
        f95_banner: remoteBanner,
      },
      { sourceOrder: ['f95'], mediaStorageMode: 'download', bannerFileExists: true },
    )

    expect(game.banner_url).toBe(localBanner)
    expect(game.banner_candidates).toEqual([localBanner, remoteBanner])
  })

  it('keeps the local and F95 fallback banners while withholding Games+ art from game IPC', async () => {
    const filename = require.resolve('../electron/ipc/games.js')
    const requireFromGames = createRequire(filename)
    const accountStore = require('../electron/accounts/accountStore.js')
    const hasAccess = vi.spyOn(accountStore, 'hasGamesPlusAccess').mockReturnValue(false)
    const handlers = new Map()
    const module = { exports: {} }
    const localBanner = 'C:/Atlas/data/images/1/banner_f95_mc.webp'
    const remoteBanner = 'https://attachments.f95zone.to/agent17/banner.jpg'

    // Exercise the real IPC and both media rules with a synthetic DB row and disk.
    try {
      runInNewContext(readFileSync(filename, 'utf8'), {
        module, process: { defaultApp: false },
        require(request) {
          if (request === 'electron') return {
            ipcMain: { handle: (channel, handler) => handlers.set(channel, handler) },
          }
          if (request === 'fs') return { promises: { access: async () => {} } }
          return requireFromGames(request)
        },
      }, { filename })
      module.exports.registerGamesHandlers({
        getAssetBasePath: () => 'C:/Atlas',
        getMediaStorageMode: () => 'download',
        getMetadataSourceOrder: () => ['lewdcorner', 'f95'],
        getGame: async () => ({
          banner_url: localBanner, banner_source: 'download', f95_banner: remoteBanner,
          lewdcorner_banner: 'https://lewdcorner.com/plus.jpg',
          lc_id: 42, lewdcornerTier: 'VIP', lewdcornerTags: 'plus tag',
        }),
      })
      const game = await handlers.get('get-game')({}, 1)
      expect(game.banner_url).toBe(localBanner)
      expect(game.banner_candidates).toEqual([localBanner, remoteBanner])
      expect(game.lewdcornerTags).toBeNull()
    } finally {
      hasAccess.mockRestore()
    }
  })

  it('uses remote media when the downloaded banner no longer exists', () => {
    const remoteBanner = 'https://attachments.f95zone.to/agent17/banner.jpg'
    const game = applyMediaSources(
      {
        banner_url: 'C:/Atlas/data/images/1/missing.webp',
        banner_source: 'download',
        f95_banner: remoteBanner,
      },
      { sourceOrder: ['f95'], mediaStorageMode: 'download', bannerFileExists: false },
    )

    expect(game.banner_url).toBe(remoteBanner)
  })
})
