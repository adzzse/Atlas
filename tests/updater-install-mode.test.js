import { describe, test, expect, vi } from 'vitest'
import fs from 'fs'
import path from 'path'
import Module from 'node:module'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)

// electron-updater's quitAndInstall(isSilent, isForceRunAfter) appends /S to the
// NSIS installer when isSilent is true. With /S the update applied with no
// window and no progress of any kind, which was indistinguishable from Atlas
// hanging on quit. Every call site must now pass isSilent = false.
//
// This is a source-level test on purpose: the call sites live in app.whenReady
// and ipcMain handlers that cannot be exercised without a real Electron main
// process, and the thing being protected is a single boolean argument that no
// behavioural test would ever notice changing.

const readSource = (relativePath) =>
  fs.readFileSync(path.join(__dirname, '..', relativePath), 'utf8')

const SOURCES = ['electron/main.js', 'electron/ipc/updater.js']

const findQuitAndInstallCalls = (source) =>
  [...source.matchAll(/autoUpdater\.quitAndInstall\(([^)]*)\)/g)].map((match) => ({
    raw: match[0],
    args: match[1].split(',').map((arg) => arg.trim()).filter(Boolean),
  }))

describe('update installs are not silent', () => {
  test('every call site exists and is accounted for', () => {
    const total = SOURCES.reduce(
      (count, file) => count + findQuitAndInstallCalls(readSource(file)).length,
      0,
    )
    // 3 today: the ipc install handler, the ipc download-and-install handler,
    // and the auto-install-after-download path in main.js. A new call site
    // should trip this and be reviewed rather than silently inherit defaults.
    expect(total).toBe(3)
  })

  for (const file of SOURCES) {
    test(`${file} never requests a silent install`, () => {
      const calls = findQuitAndInstallCalls(readSource(file))
      expect(calls.length).toBeGreaterThan(0)
      for (const call of calls) {
        // isSilent must be passed explicitly as false. Omitting it would leave
        // electron-updater's own default in play, which is not something we want
        // this behaviour to depend on.
        expect(call.args.length).toBeGreaterThanOrEqual(1)
        expect(call.args[0]).toBe('false')
      }
    })
  }

  test('the app is still relaunched after the installer finishes', () => {
    for (const file of SOURCES) {
      for (const call of findQuitAndInstallCalls(readSource(file))) {
        expect(call.args[1]).toBe('true')
      }
    }
  })

  test('Windows cannot silently apply a pending installer at quit or on download completion', () => {
    const main = readSource('electron/main.js')
    expect(main).toMatch(/autoUpdater\.installDirectory = directory/)
    expect(main).toMatch(/autoUpdater\.autoInstallOnAppQuit = false/)
    const downloaded = main.slice(main.indexOf("autoUpdater.on('update-downloaded'"), main.indexOf("autoUpdater.on('error'"))
    expect(downloaded.lastIndexOf('if (reportUpdateBlock()) return')).toBeLessThan(downloaded.indexOf('autoUpdater.quitAndInstall('))
    expect(downloaded).toContain('if (reportUpdateBlock()) return')
    const installer = readSource('build/installer.nsh')
    expect(installer).toMatch(/!macro customInit[\s\S]*?\$\{If\} \$\{isUpdated\}[\s\S]*?SetErrorLevel 2[\s\S]*?Quit[\s\S]*?\$\{EndIf\}/)
  })

  test.each([false, true])('Windows IPC rechecks installer eligibility on every action (eligible=%s)', async (eligible) => {
    const handlers = new Map()
    const modulePath = require.resolve('../electron/ipc/updater.js')
    const originalLoad = Module._load
    const originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform')
    try {
      Object.defineProperty(process, 'platform', { ...originalPlatform, value: 'win32' })
      Module._load = function (request, ...rest) {
        if (request === 'electron') return {
          BrowserWindow: { getAllWindows: () => [] },
          ipcMain: { handle: (name, fn) => handlers.set(name, fn) },
        }
        return originalLoad.call(this, request, ...rest)
      }
      delete require.cache[modulePath]
      const ctx = {
        autoUpdater: { downloadUpdate: vi.fn(), quitAndInstall: vi.fn(), checkForUpdates: vi.fn() },
        getUpdateBlock: vi.fn(() => eligible ? null : {
          success: false, code: 'UPDATE_WINDOWS_BRIDGE_REQUIRED', retryable: false,
        }),
        updateDownloaded: true, installAfterDownload: false, lastUpdateStatus: { status: 'downloaded' },
      }
      require(modulePath)(ctx)
      for (const channel of ['download-app-update', 'download-and-install-app-update', 'install-app-update']) {
        const result = await handlers.get(channel)()
        expect(result.success).toBe(eligible)
        if (!eligible) expect(result.code).toBe('UPDATE_WINDOWS_BRIDGE_REQUIRED')
      }
      expect(ctx.getUpdateBlock).toHaveBeenCalledTimes(3)
      expect(ctx.autoUpdater.downloadUpdate).toHaveBeenCalledTimes(eligible ? 1 : 0)
      expect(ctx.autoUpdater.quitAndInstall).toHaveBeenCalledTimes(eligible ? 2 : 0)
      expect(ctx.installAfterDownload).toBe(false)
      expect(await handlers.get('check-app-update')()).toEqual({ success: true })
      expect(ctx.autoUpdater.checkForUpdates).toHaveBeenCalledOnce()
    } finally {
      Object.defineProperty(process, 'platform', originalPlatform)
      Module._load = originalLoad
      delete require.cache[modulePath]
    }
  })
})
