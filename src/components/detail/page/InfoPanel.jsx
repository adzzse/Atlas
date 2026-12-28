import { useEffect, useState } from 'react'
import useImageFallback from '../../../hooks/useImageFallback.js'
import SafeImage from '../../ui/SafeImage.jsx'
import { getSteamAppId, selectedSteamAppId, isGogGame, htmlToText } from './gameDetailUtils.js'

const CHANGELOG_ERROR = 'Could not load the F95zone changelog.'
const DAY_MS = 24 * 60 * 60 * 1000
const VERSION_RECHECK_MS = 5 * 60 * 1000
const RELEASE_HEADING = /^(?:v(?:ersion)?\s*\d[\w.]*|\d+\.\d[\w.]*|(?:chapter|episode|part)\s+\d+[a-z]?)\s*:?$/i

// F95 and the catalog can spell the same version with or without a prefix.
const versionLabel = value => String(value || '').trim().toLowerCase()
  .replace(/^(?:version\s+|v\s*)(?=\d)/, '').replace(/\s*:\s*$/, '')

// Recheck same-version edits daily. Briefly reuse a recent download even if
// the catalog and the thread disagree about the version.
function shouldRefreshChangelog(snapshot, latestVersion) {
  // Older snapshots can display offline while About retrieves the bold spans.
  if (snapshot.overview === null || snapshot.overviewLayout === null || Array.isArray(snapshot.overviewLayout)) return true
  const age = Date.now() - snapshot.fetchedAt
  const saved = versionLabel(snapshot.version)
  const latest = versionLabel(latestVersion)
  const versionChanged = latest && latest !== 'unknown' && saved && saved !== 'unknown' && latest !== saved
  return age >= DAY_MS || (age >= VERSION_RECHECK_MS && versionChanged)
}

// Use the thread's own release heading when it identifies the newest section.
// Free-form posts still get a readable preview and retain their original order.
function changelogPreview(changelog, version) {
  const lines = changelog.split('\n')
  const headings = lines.flatMap((line, index) => RELEASE_HEADING.test(line.trim()) ? [index] : [])
  const latest = headings.find(index => versionLabel(lines[index]) === versionLabel(version))
  if (latest !== undefined) {
    const next = headings.find(index => index > latest)
    return lines.slice(latest, next).join('\n').trim()
  }
  return lines.slice(0, 8).join('\n').slice(0, 850).trimEnd()
}

// Keep expansion local to the visible thread so navigation starts compact.
function ChangelogText({ changelog, version }) {
  const [expanded, setExpanded] = useState(false)
  const preview = changelogPreview(changelog, version)
  return (
    <>
      <div style={{ fontSize: 12, lineHeight: 1.5, color: 'var(--color-text)', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
        {expanded ? changelog : preview}
      </div>
      {preview !== changelog && (
        <button
          type="button"
          aria-expanded={expanded}
          onClick={() => setExpanded(value => !value)}
          className="mt-2 text-xs hover:underline"
          style={{ color: 'var(--color-detail-accent-text)' }}
        >
          {expanded ? 'Show less' : 'Show full changelog'}
        </button>
      )}
    </>
  )
}

// About / description panel shown directly beneath the action bar. Hidden by
// default; toggled by the info button in the action bar. Steam-style: the
// description is clamped to a few lines with an inline "Read More" that expands
// it in place. For Steam/GOG games it also shows the portrait box art on the left.
export default function InfoPanel({ game, selectedVersion, latestVersion, isUpdateAvailable }) {
  const primaryAppId = getSteamAppId(game)
  const seasonAppId = selectedSteamAppId(selectedVersion)
  const appid = seasonAppId || primaryAppId
  const useRecordArt = !seasonAppId || String(seasonAppId) === String(primaryAppId)
  const gog = isGogGame(game)

  const capsuleChain = [
    useRecordArt && game.steam_library_capsule,
    seasonAppId && selectedVersion.steam_library_capsule,
    appid && `https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/${appid}/library_600x900.jpg`,
    // GOG box art (portrait) lives in gog_library_capsule.
    useRecordArt && game.gog_library_capsule,
  ].filter(Boolean)
  const { src: capsuleUrl, failed: capsuleFailed } = useImageFallback(capsuleChain)
  const showCapsule = (appid || gog) && capsuleUrl && !capsuleFailed

  const localChangelog = htmlToText(game.changelog)
  const readCached = globalThis.window?.electronAPI?.getCachedF95Changelog
  const request = globalThis.window?.electronAPI?.updateLinksGet
  const threadId = request && (!localChangelog || !game.has_local_overview) ? (game.f95_id || game.f95Id) : null
  const [f95Result, setF95Result] = useState(null)

  // About mounts on demand. Render the saved snapshot before any network
  // refresh and keep it visible if the session expired or F95 is unavailable.
  useEffect(() => {
    if (!threadId) return
    let stale = false

    // The renderer can move to another game before either IPC call completes.
    async function loadChangelog() {
      const snapshot = await readCached?.({ threadId }).catch(() => null)
      if (stale) return
      if (snapshot) {
        setF95Result({ threadId, ...snapshot, status: '' })
        if (!shouldRefreshChangelog(snapshot, latestVersion)) return
      }

      let status = snapshot?.changelog
        ? 'Could not refresh from F95zone. Showing saved changelog.'
        : CHANGELOG_ERROR
      try {
        const result = await request(snapshot ? { threadId, force: true } : { threadId })
        if (stale) return
        if (result?.ok) {
          setF95Result({ threadId, overview: result.overview, overviewLayout: result.overviewLayout, changelog: result.changelog, version: result.version, status: '' })
          return
        }
        if (['NO_SESSION', 'NOT_LOGGED_IN'].includes(result?.code)) {
          status = 'Sign in to F95zone in Settings to view the changelog.'
        }
      } catch {
        // IPC errors use the same status as a failed F95 request.
      }
      if (!stale) setF95Result({ threadId, ...snapshot, status })
    }

    loadChangelog()
    return () => { stale = true }
  }, [latestVersion, readCached, request, threadId])

  const currentF95 = f95Result?.threadId === threadId ? f95Result : null
  // A thread overview repairs truncated catalog text without masking local edits.
  const threadOverview = !game.has_local_overview && currentF95?.overview
  const description = threadOverview || htmlToText(game.overview)
  const overviewLayout = threadOverview && currentF95.overviewLayout
  const overviewBlocks = Array.isArray(overviewLayout) ? overviewLayout : overviewLayout?.blocks
  const changelog = localChangelog || currentF95?.changelog
  const changelogStatus = !localChangelog && threadId && (currentF95 ? currentF95.status : 'Loading changelog from F95zone…')

  // Nothing to show -> render nothing (keeps the page tight for sparse records).
  if (!showCapsule && !description && !changelog && !changelogStatus && !isUpdateAvailable) return null

  return (
    <div className="mx-6 mt-4 bg-secondary border border-border" style={{ padding: '20px 24px' }}>
      {isUpdateAvailable && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, marginBottom: 16, padding: '8px 12px', background: 'color-mix(in srgb, var(--color-detail-accent) 15%, transparent)', border: '1px solid color-mix(in srgb, var(--color-detail-accent) 30%, transparent)', borderRadius: 2 }}>
          <i className="fas fa-arrow-circle-up" style={{ color: 'var(--color-detail-accent)' }}></i>
          <span style={{ color: 'var(--color-detail-accent-text)' }}>Update available &mdash; {latestVersion}</span>
        </div>
      )}

      <div style={{ display: 'flex', gap: 24, alignItems: 'flex-start', flexWrap: 'wrap' }}>
        {showCapsule && (
          <div style={{ flexShrink: 0, width: 200, maxWidth: '100%' }}>
            <SafeImage
              src={capsuleUrl}
              alt={`${game.title || 'Game'} box art`}
              fallbackLabel="Box art unavailable"
              style={{ width: '100%', height: 'auto', maxHeight: 300, objectFit: 'contain', objectPosition: 'top', display: 'block', borderRadius: 4 }}
            />
          </div>
        )}

        <div style={{ flex: '1 1 320px', minWidth: 0 }}>
          <div style={{ fontSize: 11, fontWeight: 700, letterSpacing: '0.08em', color: 'var(--color-muted)', textTransform: 'uppercase', marginBottom: 8 }}>
            About
          </div>
          {description ? (
            <div
              style={{
                fontSize: 13,
                lineHeight: 1.55,
                color: 'var(--color-text)',
                whiteSpace: 'pre-wrap',
                overflowWrap: 'anywhere',
              }}
            >
              {overviewBlocks?.length
                ? overviewBlocks.map(({ align, text, runs }, index) => (
                  <div key={index} style={{ textAlign: align || undefined }}>
                    {runs ? runs.map(({ text, bold }, runIndex) => bold ? <strong key={runIndex}>{text}</strong> : text) : text}
                  </div>
                ))
                : description}
            </div>
          ) : (
            <div style={{ color: 'var(--color-muted)', fontSize: 13 }}>No description available</div>
          )}

          {(changelog || changelogStatus) && (
            <div style={{ marginTop: 18 }}>
              <div style={{ fontSize: 11, fontWeight: 700, letterSpacing: '0.08em', color: 'var(--color-muted)', textTransform: 'uppercase', marginBottom: 8 }}>
                Changelog
              </div>
              {changelog && (
                <ChangelogText
                  key={threadId || game.record_id || game.title}
                  changelog={changelog}
                  version={currentF95?.version || latestVersion}
                />
              )}
              {changelogStatus && (
                <div role="status" style={{ color: 'var(--color-muted)', fontSize: 12 }}>{changelogStatus}</div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
