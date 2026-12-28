import { describe, it, expect, vi, afterEach } from 'vitest'
import Module from 'module'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { isCloudflareChallenge, F95_HOST } from '../electron/downloads/maskedResolver.js'

// Covers the F95 403-challenge handoff: headless fetch answers
// cf-mitigated=challenge, so the thread loads in a real window instead.
// The window module is stubbed (no BrowserWindow under test); what is
// verified is the delegation, its arguments, and that the returned HTML
// flows through the existing parser into offerable links. The fallback
// branch logic itself is unit-tested against the real helper in
// window-fallback.test.js; this stub copy only has to mirror it.

const COOKIES = 'xf_user=1; xf_session=2'

const f95page = (loggedIn, body, contentKey = 'thread-308445', title = 'Summertime Saga [v21.0.0 wip.8194] [Kompas Productions] | F95zone') =>
  `<html data-content-key="${contentKey}" data-logged-in="${loggedIn}">` +
  `<head><title>${title}</title></head>` +
  `<div class="bbWrapper">${body}</div></html>`

const bodyWithMega = `<b>DOWNLOAD</b><br><a href="https://mega.nz/file/abc">MEGA</a>`

// Use the same XenForo markup for labelled changelogs and unrelated spoilers.
const spoiler = (title, content) => '<div class="bbCodeSpoiler"><button class="bbCodeSpoiler-button">' +
  'Spoiler: <span class="bbCodeSpoiler-button-title">' + title + '</span></button>' +
  '<div class="bbCodeSpoiler-content"><div class="bbCodeBlock-content">' + content + '</div></div></div>'

const challengeResponse = () => ({
  ok: false,
  status: 403,
  headers: { get: (name) => (String(name).toLowerCase() === 'cf-mitigated' ? 'challenge' : null) },
})

let restoreLoad = null

const installStubs = ({ windowHtml = null, withPartition = false, cookieHeader = COOKIES, dbModule = {} } = {}) => {
  // Records every cookie seeded into the resolver partition's jar (name, value).
  const partitionSeeds = []
  const fakeSes = {
    fetch: vi.fn(async () => ({
      ok: true,
      status: 200,
      text: async () => f95page('true', bodyWithMega),
    })),
    cookies: {
      set: vi.fn(async ({ name, value }) => {
        partitionSeeds.push([name, value])
      }),
    },
  }
  const fetchViaWindow = vi.fn(async () => windowHtml)
  const windowStub = {
    isAvailable: () => windowHtml !== null,
    fetchThreadHtmlViaWindow: fetchViaWindow,
    // Mirrors the real tail so the delegation arguments stay asserted here.
    withWindowFallback: async (threadId, cookies, { response, siteLabel, host = F95_HOST, onSteer } = {}) => {
      const viaWindow = async () => {
        if (onSteer) onSteer(response.status)
        return fetchViaWindow(threadId, cookies, { host })
      }
      if (!response.ok) {
        if (response.status === 403 && windowHtml !== null) return { html: await viaWindow(), stages: {} }
        throw new Error(`${siteLabel} returned ${response.status} for thread ${threadId}`)
      }
      const body = await response.text()
      if (isCloudflareChallenge(body) && windowHtml !== null) return { html: await viaWindow(), stages: {} }
      return { html: body, stages: {} }
    },
  }
  const accountStub = {
    ensureFreshCookies: vi.fn(async () => true),
    getCookieHeaderForUrl: vi.fn(() => cookieHeader),
  }
  const handlers = new Map()
  const electronStub = { ipcMain: { handle: (channel, handler) => handlers.set(channel, handler) } }
  if (withPartition) electronStub.session = { fromPartition: () => fakeSes }
  const originalLoad = Module._load
  Module._load = function patched(request, parent, isMain) {
    if (request === 'electron') return electronStub
    if (request === '../db/index' && parent?.filename.endsWith('updateLinks.js')) return dbModule
    if (String(request).endsWith('accounts/accountStore')) return accountStub
    if (String(request).endsWith('downloads/forumWindowFetch')) return windowStub
    return originalLoad.call(this, request, parent, isMain)
  }
  restoreLoad = () => {
    Module._load = originalLoad
  }
  return { windowStub, partitionSeeds, fakeSes, handlers, accountStub }
}

afterEach(() => {
  if (restoreLoad) {
    restoreLoad()
    restoreLoad = null
  }
  vi.unstubAllGlobals()
  vi.resetModules()
})

const fresh = (path) => {
  const resolved = require.resolve(path)
  delete require.cache[resolved]
  return require(path)
}

describe('f95 challenge fallback', () => {
  it.each([
    [
      '<div class="bbCodeSpoiler"><button class="bbCodeSpoiler-button">' +
        'Spoiler: <span class="bbCodeSpoiler-button-title">Change-Log:</span></button>' +
        '<div class="bbCodeSpoiler-content"><div class="bbCodeBlock-content">' +
        '<b>v2.0</b><br>New &amp; improved<div><ul><li>Fixed saves</li></ul></div>' +
        '</div></div></div>',
      'v2.0\nNew & improved\n• Fixed saves',
    ],
    [
      '<span><strong>Changelog</strong>:</span><br><b>v2.0</b><br>Fixed saves<br>' +
        '<strong>Installation:</strong><br>Extract and run<br>',
      'v2.0\nFixed saves',
    ],
    [
      'Overview:<br>Example<br>Change log:<br>Fixed mobile saves<br>Installation:<br>Extract and run<br>',
      'Fixed mobile saves',
    ],
    [
      '<span style="color: red">Changelog:</span><br>Fixed saves<br>',
      'Fixed saves',
    ],
    [
      '<b>Changelog</b><br>' + spoiler('', '<ul><li>First release</li></ul>') +
        '<br><b>Developer\'s note</b><br>' + spoiler('', 'Thanks for playing') +
        '<div><b>Download</b><br>Win: Mirror</div>',
      '• First release',
    ],
    [
      '<b>Changelog</b><br>' + spoiler('', 'Fixed the checkpoint') +
        '<div>Message from the team</div><br>Thank you!',
      'Fixed the checkpoint',
    ],
    [
      '<b>Changelog</b><br>Check the <b>Downloads</b> page for the new build.<br>' +
        '<div>Developer’s Note</div>' + spoiler('', 'Thanks for playing'),
      'Check the Downloads page for the new build.',
    ],
    [
      '<b>Change log:</b><br><b>v3.0</b><br>Current notes<br>' +
        spoiler('Changelog v2.0', 'Earlier notes') +
        spoiler('Installation', 'Unpack here') +
        spoiler('Change-Log', spoiler('v1.0', 'Original notes')),
      'v3.0\nCurrent notes\n\nv2.0\nEarlier notes\n\nv1.0\nOriginal notes',
    ],
    ['<b>Overview:</b><br>Nothing new<br>', ''],
  ])('returns and caches the original post changelog (%#)', async (section, expected) => {
    installStubs()
    const updateLinks = fresh('../electron/ipc/updateLinks.js')
    const post = (content) => '<article class="message-body"><div class="bbWrapper">' + content + '</div></article>'
    const html = '<html data-content-key="thread-308445" data-logged-in="true"><div class="bbWrapper">Profile</div>' +
      post(section + bodyWithMega) + post('<b>Changelog:</b><br>A reply.') + '</html>'
    const fetchThread = vi.fn(async () => ({ ok: true, status: 200, text: async () => html }))
    vi.stubGlobal('fetch', fetchThread)

    const result = await updateLinks.getUpdateLinks('308445')
    expect(result.changelog).toBe(expected)
    expect(result.links[0].host).toContain('mega')
    const cached = await updateLinks.getUpdateLinks('308445')
    expect(cached).toMatchObject({ changelog: expected, cached: true })
    expect(fetchThread).toHaveBeenCalledOnce()
  })

  it('returns the whole Overview even when the title and sentences are bold', async () => {
    installStubs()
    const updateLinks = fresh('../electron/ipc/updateLinks.js')
    const html = f95page('true',
      '<div style="text-align: center"><b>Overview:</b><br>' +
      'In <b>Gatekeeper 17</b>, choose who passes the gate.<br>' +
      '<strong>Every <b>decision</b> counts.</strong><br><i>Remember your first shift.</i></div>' +
      '<p style="text-align: right">See you at the gate.</p>' +
      '<div><b>Thread Updated:</b> 2026-12-27</div>' +
      '<b>Changelog</b><br>' + spoiler('', 'First release') + bodyWithMega)
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, text: async () => html })))

    const result = await updateLinks.getUpdateLinks('308445')
    expect(result.overview).toBe(
      'In Gatekeeper 17, choose who passes the gate.\nEvery decision counts.\nRemember your first shift.\nSee you at the gate.',
    )
    expect(result.overviewLayout).toEqual({ blocks: [
      { align: 'center', runs: [
        { text: 'In ' },
        { text: 'Gatekeeper 17', bold: true },
        { text: ', choose who passes the gate.\n' },
        { text: 'Every decision counts.', bold: true },
        { text: '\nRemember your first shift.' },
      ] },
      { align: 'right', runs: [{ text: 'See you at the gate.' }] },
    ] })
    expect(result.changelog).toBe('First release')
  })

  it('keeps a successful Update snapshot across restart and replaces it after a successful refresh', async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-f95-changelog-'))
    const dbModule = require('../electron/db/index.js')
    const close = () => new Promise((resolve, reject) => dbModule.db.close(err => err ? reject(err) : resolve()))
    const legacy = new (require('sqlite3').Database)(path.join(dataDir, 'data.db'))
    try {
      await new Promise((resolve, reject) => legacy.exec(`
        CREATE TABLE f95_changelog_cache (
          f95_id INTEGER PRIMARY KEY, changelog TEXT NOT NULL, version TEXT NOT NULL, fetched_at INTEGER NOT NULL
        );
        INSERT INTO f95_changelog_cache VALUES (308445, 'Legacy notes', 'v1.0', 123);
      `, err => err ? reject(err) : resolve()))
    } finally {
      await new Promise((resolve, reject) => legacy.close(err => err ? reject(err) : resolve()))
    }
    dbModule.initializeDatabase(dataDir)
    const { handlers } = installStubs({ dbModule })
    const release = f95page('true', '<div style="text-align: center"><b>Overview:</b><br>The whole description</div>' +
      spoiler('Changelog', '<b>v2.0</b><br>Older notes') + bodyWithMega)
    const freshPost = f95page('true', bodyWithMega)
    const fetchThread = vi.fn()
      .mockResolvedValueOnce({ ok: true, text: async () => release })
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({ ok: true, text: async () => freshPost })
    vi.stubGlobal('fetch', fetchThread)

    try {
      fresh('../electron/ipc/updateLinks.js')()
      const params = { threadId: '308445' }
      expect(await handlers.get('f95-changelog-cache-get')(null, params)).toEqual({
        overview: null, overviewLayout: null, changelog: 'Legacy notes', version: 'v1.0', fetchedAt: 123,
      })
      expect(await handlers.get('update-links-get')(null, params)).toMatchObject({ ok: true, changelogSaved: true })
      await close()
      dbModule.initializeDatabase(dataDir)
      fresh('../electron/ipc/updateLinks.js')()
      const read = handlers.get('f95-changelog-cache-get')
      const update = handlers.get('update-links-get')
      const snapshot = await read(null, params)
      expect(snapshot).toEqual({
        overview: 'The whole description',
        overviewLayout: { blocks: [{ align: 'center', runs: [{ text: 'The whole description' }] }] },
        changelog: 'v2.0\nOlder notes',
        version: 'v21.0.0 wip.8194', fetchedAt: expect.any(Number),
      })
      expect(fetchThread).toHaveBeenCalledOnce()

      expect(await update(null, { ...params, force: true })).toMatchObject({ ok: false, error: 'offline' })
      expect(await read(null, params)).toEqual(snapshot)
      expect(await update(null, { ...params, force: true })).toMatchObject({ ok: true, changelog: '' })
      expect(await read(null, params)).toMatchObject({ changelog: '' })
    } finally {
      await close()
      fs.rmSync(dataDir, { recursive: true, force: true })
    }
  })

  it('shares an in-flight F95 request with a simultaneous forced refresh', async () => {
    installStubs()
    const updateLinks = fresh('../electron/ipc/updateLinks.js')
    const html = f95page('true', spoiler('Changelog', 'Shared') + bodyWithMega)
    const fetchThread = vi.fn(async () => ({ ok: true, text: async () => html }))
    vi.stubGlobal('fetch', fetchThread)

    const results = await Promise.all([
      updateLinks.getUpdateLinks('308445'),
      updateLinks.getUpdateLinks('308445', { force: true }),
    ])
    expect(results.map(result => result.changelog)).toEqual(['Shared', 'Shared'])
    expect(fetchThread).toHaveBeenCalledOnce()
  })

  it('reuses the saved session after the batch has read an authenticated thread', async () => {
    const { accountStub } = installStubs()
    const updateLinks = fresh('../electron/ipc/updateLinks.js')
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, text: async () => f95page('true', bodyWithMega) })))
    expect(await updateLinks.getUpdateLinks('308445')).toMatchObject({ ok: true })
    expect(await updateLinks.getUpdateLinks('308446', { force: true, reuseSession: true })).toMatchObject({ ok: true })
    expect(accountStub.ensureFreshCookies).toHaveBeenCalledOnce()
  })

  it('reports an unreadable first post without treating it as a whole-session error', async () => {
    const { handlers } = installStubs()
    fresh('../electron/ipc/updateLinks.js')()
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true, text: async () => '<html data-logged-in="false"><body>Login Required</body></html>',
    })))
    expect(await handlers.get('update-links-get')(null, { threadId: '308445' })).toMatchObject({
      ok: false, code: 'THREAD_UNREADABLE', error: expect.stringContaining('first post'),
    })
  })

  it('signals F95 rate limiting so a library refresh can stop', async () => {
    installStubs()
    const updateLinks = fresh('../electron/ipc/updateLinks.js')
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 429 })))
    await expect(updateLinks.getUpdateLinks('308445')).rejects.toMatchObject({ code: 'RATE_LIMITED' })
  })

  it('loads the thread in a window when the headless fetch is challenged', async () => {
    const { windowStub } = installStubs({ windowHtml: f95page('true', bodyWithMega) })
    const updateLinks = fresh('../electron/ipc/updateLinks.js')
    vi.stubGlobal('fetch', vi.fn(async () => challengeResponse()))

    const result = await updateLinks.getUpdateLinks('308445', { force: true })
    expect(windowStub.fetchThreadHtmlViaWindow).toHaveBeenCalledWith(
      '308445',
      COOKIES,
      { host: F95_HOST },
    )
    expect(result.ok).toBe(true)
    expect(result.links.length).toBeGreaterThan(0)
    expect(result.links[0].host).toContain('mega')
    expect(result.version).toBe('v21.0.0 wip.8194')
  })

  it('loads the thread in a window when Chromium hits a redirect loop', async () => {
    const html = f95page('true', spoiler('Changelog', '<b>v0.21</b><br>New notes') + bodyWithMega,
      'thread-295917', 'Thirteenth Goddess [v0.21] [kereru~dev] | F95zone')
    const { windowStub, fakeSes } = installStubs({ windowHtml: html, withPartition: true })
    fakeSes.fetch.mockRejectedValueOnce(new Error('net::ERR_TOO_MANY_REDIRECTS'))
    const updateLinks = fresh('../electron/ipc/updateLinks.js')

    const result = await updateLinks.getUpdateLinks('295917', { force: true })

    expect(windowStub.fetchThreadHtmlViaWindow).toHaveBeenCalledExactlyOnceWith(
      '295917', COOKIES,
    )
    expect(result).toMatchObject({ ok: true, version: 'v0.21', changelog: 'v0.21\nNew notes' })
  })

  it('throws the 403 when no window runtime is available', async () => {
    installStubs({ windowHtml: null })
    const updateLinks = fresh('../electron/ipc/updateLinks.js')
    vi.stubGlobal('fetch', vi.fn(async () => challengeResponse()))

    await expect(updateLinks.getUpdateLinks('308445', { force: true })).rejects.toThrow(
      'F95zone returned 403 for thread 308445',
    )
  })

  it('seeds the partition jar with forum cookies before ses.fetch — Chromium strips a manual Cookie header', async () => {
    const { partitionSeeds, fakeSes } = installStubs({
      withPartition: true,
      cookieHeader: 'xf_user=1; xf_session=2; cf_clearance=stale-harvest',
    })
    const updateLinks = fresh('../electron/ipc/updateLinks.js')

    const result = await updateLinks.getUpdateLinks('308445', { force: true })

    expect(result.ok).toBe(true)
    expect(result.links.length).toBeGreaterThan(0)
    expect(partitionSeeds).toEqual(
      expect.arrayContaining([
        ['xf_user', '1'],
        ['xf_session', '2'],
      ]),
    )
    // A stale harvested grant must never overwrite a solved one in the jar.
    expect(partitionSeeds.some(([name]) => name === 'cf_clearance')).toBe(false)
    // Seeding must precede the fetch, or the request rides whatever stale
    // cookies happen to sit in the jar for exactly one request.
    expect(Math.max(...fakeSes.cookies.set.mock.invocationCallOrder)).toBeLessThan(
      Math.min(...fakeSes.fetch.mock.invocationCallOrder),
    )
  })

  it('routes a challenge delivered as HTTP 200 into the window instead of parsing it as a guest page', async () => {
    const { windowStub } = installStubs({ windowHtml: f95page('true', bodyWithMega) })
    const updateLinks = fresh('../electron/ipc/updateLinks.js')
    const challengeBody = '<html><body>Just a moment... Enable JavaScript and cookies to continue.</body></html>'
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, text: async () => challengeBody })))

    const result = await updateLinks.getUpdateLinks('308445', { force: true })

    expect(windowStub.fetchThreadHtmlViaWindow).toHaveBeenCalled()
    expect(result.ok).toBe(true)
    expect(result.links.length).toBeGreaterThan(0)
  })

  it('passes stripped cookies to the window fallback when the partition session exists', async () => {
    const { windowStub, fakeSes } = installStubs({
      windowHtml: f95page('true', bodyWithMega),
      withPartition: true,
      cookieHeader: 'xf_user=1; xf_session=2; cf_clearance=stale-harvest',
    })
    // Partition present means ses.fetch is the stack under test; it answers
    // the challenge, which must hand the window the stripped forum header.
    fakeSes.fetch = vi.fn(async () => challengeResponse())
    const updateLinks = fresh('../electron/ipc/updateLinks.js')

    const result = await updateLinks.getUpdateLinks('308445', { force: true })

    expect(windowStub.fetchThreadHtmlViaWindow).toHaveBeenCalledWith(
      '308445',
      'xf_user=1; xf_session=2',
      { host: F95_HOST },
    )
    expect(result.ok).toBe(true)
    expect(result.links.length).toBeGreaterThan(0)
  })

  it('throws the parse error when a 200 challenge arrives with no window runtime', async () => {
    installStubs({ windowHtml: null })
    const updateLinks = fresh('../electron/ipc/updateLinks.js')
    const challengeBody = '<html><body>Just a moment... Enable JavaScript and cookies to continue.</body></html>'
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, text: async () => challengeBody })))

    await expect(updateLinks.getUpdateLinks('308445', { force: true })).rejects.toThrow(
      'Could not read the thread',
    )
  })

  it('offers dl-redirect mirrors with the favicon-recovered host through getUpdateLinks', async () => {
    const dl = (t, style, label) =>
      `<a href="https://f95zone.to/dl/21960808/?u=45151&k=5fbe367c8e88&r=1792644872&t=${t}"`
      + (style ? ` style="background-image: url(&quot;${style}&quot;);"` : "")
      + `>${label}</a>`
    const bodyWithDl = `<b>DOWNLOAD</b><br><b>Win</b>: `
      + dl('B', 'https://external-content.duckduckgo.com/ip3/bzzhr.to.ico', 'BUZZHEAVIER') + ` - `
      + dl('C', 'https://external-content.duckduckgo.com/ip3/datanodes.to.ico', 'DATANODES')
    const { fakeSes } = installStubs({ withPartition: true })
    // The parser's host recovery is the behavior under test; the fetch only
    // has to hand it a logged-in /dl/ thread page.
    fakeSes.fetch = vi.fn(async () => ({
      ok: true,
      status: 200,
      text: async () => f95page('true', bodyWithDl),
    }))
    const updateLinks = fresh('../electron/ipc/updateLinks.js')

    const result = await updateLinks.getUpdateLinks('308445', { force: true })

    const bzzhr = result.links.find((link) => link.host === 'bzzhr.to')
    const datanodes = result.links.find((link) => link.host === 'datanodes.to')
    expect(bzzhr).toBeDefined()
    expect(bzzhr.unsupported).toBeUndefined()
    expect(bzzhr.masked).toBe(true)
    expect(datanodes).toBeDefined()
    expect(datanodes.unsupported).toBe(true)
  })
})
