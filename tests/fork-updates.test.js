import { describe, it, expect, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const SemVer = require('electron-updater/node_modules/semver').SemVer
const main = fs.readFileSync(path.join(__dirname, '../electron/main.js'), 'utf8')

// Run the real channel functions without booting Electron or touching user data.
function updaterContext(version = '0.9.9-fork.1') {
  const autoUpdater = {
    currentVersion: new SemVer(version),
    setFeedURL: vi.fn(),
  }
  const ctx = vm.createContext({
    app: { getVersion: () => version },
    appConfig: { Updates: { stableVersion: '0.9.8', nightlyVersion: '0.9.9-nightly.494', forkVersion: version } },
    autoUpdater,
    appRepo: require('../electron/config/appRepo.js'),
    upstreamRepo: require('../electron/config/upstreamRepo.json'),
    PlatformUpdateProvider: class PlatformUpdateProvider {},
    activeAppUpdateBranch: null,
    lastUpdateStatus: { status: 'idle' },
    updateInfo: null,
    updateDownloaded: false,
    installAfterDownload: false,
    semver: null,
    writeConfigSafely: vi.fn(),
    sendUpdateStatus: vi.fn(),
    updaterLog: vi.fn(),
    console: { log: vi.fn() },
  })
  vm.runInContext(main.slice(main.indexOf('function normalizeAppUpdateBranch('), main.indexOf('\nconfigureAppUpdateBranch(getDefaultAppUpdateBranch())')), ctx)
  return ctx
}

describe('personal update channels', () => {
  it.each([
    ['0.9.9', 'stable'],
    ['0.9.9-nightly.494', 'nightly'],
    ['0.9.9-fork.1', 'fork'],
  ])('identifies the actual build %s independently of settings', (version, branch) => {
    const ctx = updaterContext(version)
    expect(ctx.getDefaultAppUpdateBranch()).toBe(branch)
  })

  it.each([
    ['stable', 'The-Nautilus-Society', 'latest', false, '0.9.8'],
    ['nightly', 'The-Nautilus-Society', 'nightly', true, '0.9.9-nightly.494'],
    ['fork', 'adzzse', 'fork', true, '0.9.9-fork.1'],
  ])('routes %s to its own feed and installed-version baseline', (branch, owner, channel, prerelease, baseline) => {
    const ctx = updaterContext()
    ctx.configureAppUpdateBranch(branch)
    const provider = branch === 'fork'
      ? { provider: 'github' }
      : { provider: 'custom', updateProvider: ctx.PlatformUpdateProvider }
    expect(ctx.autoUpdater.setFeedURL).toHaveBeenCalledWith({ ...provider, owner, repo: 'Atlas', channel })
    expect(ctx.autoUpdater.channel).toBe(channel)
    expect(ctx.autoUpdater.allowPrerelease).toBe(prerelease)
    expect(ctx.autoUpdater.allowDowngrade).toBe(false)
    expect(ctx.autoUpdater.currentVersion.format()).toBe(baseline)
    expect(ctx.autoUpdater.currentVersion).toBeInstanceOf(SemVer)
  })

  it('records a fork build without overwriting the official channel baselines', () => {
    const ctx = updaterContext()
    ctx.recordRunningBuildVersion()
    expect(ctx.appConfig.Updates).toEqual({ stableVersion: '0.9.8', nightlyVersion: '0.9.9-nightly.494', forkVersion: '0.9.9-fork.1' })
  })

  it.each(['checking', 'downloading', 'downloaded', 'installing'])('rejects a channel switch while %s', (status) => {
    const ctx = updaterContext()
    ctx.activeAppUpdateBranch = 'fork'
    ctx.lastUpdateStatus = { status }
    expect(() => ctx.configureAppUpdateBranch('nightly', { resetStatus: true })).toThrow()
    expect(ctx.autoUpdater.setFeedURL).not.toHaveBeenCalled()
    expect(ctx.activeAppUpdateBranch).toBe('fork')
  })

  it('clears an available offer when switching before a download', () => {
    const ctx = updaterContext()
    ctx.configureAppUpdateBranch('fork')
    ctx.lastUpdateStatus = { status: 'available' }
    ctx.updateInfo = { version: '0.9.9-fork.2' }
    ctx.autoUpdater.updateInfoAndProvider = { old: true }
    ctx.configureAppUpdateBranch('stable', { resetStatus: true })
    expect(ctx.updateInfo).toBeNull()
    expect(ctx.autoUpdater.updateInfoAndProvider).toBeNull()
    expect(ctx.sendUpdateStatus).toHaveBeenCalledWith({ status: 'idle' }, 'update-branch-changed')
  })
})
