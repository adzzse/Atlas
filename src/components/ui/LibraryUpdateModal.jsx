// ── Updates chooser ──────────────────────────────────────────────────────────
//
// What the nav's UPDATES button opens now. It used to open RefreshMediaModal
// directly, whose two options are two MODES of one action (fill missing
// metadata vs overwrite all of it). The two new entries are not modes of that
// action at all - one checks for a new build of Atlas, the other walks the
// library asking for download links - so adding them as two more radios beside
// "Refresh missing data only" would have made a radio group where the third
// choice changes what the confirm button does entirely.
//
// So this is a chooser, and each choice hands off. Picking the metadata refresh
// closes this and opens the existing RefreshMediaModal untouched, which is why
// that component is not modified here: it is still the per-game refresh dialog
// on the detail page, and a scope flag threaded through it to serve both would
// be a shared component with two personalities.

import { useRef, useState } from 'react'
import { useEscapeKey } from '../../hooks/useEscapeKey.js'

const ACTIONS = [
  {
    id: 'metadata',
    icon: 'fa-rotate',
    title: 'Refresh library metadata',
    body: 'Sync the game database, then re-fetch metadata and artwork. You choose whether to fill gaps or overwrite everything.',
  },
  {
    id: 'client',
    icon: 'fa-download',
    title: 'Check for client updates',
    body: 'Ask whether a newer build of Atlas is available. The result appears as a notification.',
  },
  {
    id: 'changelogs',
    icon: 'fa-list-alt',
    title: 'Refresh F95 changelogs',
    body: 'Fetch and save changelogs for all F95-linked games in your library.'
  },
  {
    id: 'games',
    icon: 'fa-layer-group',
    title: 'Update all games',
    // The count is the point of this line. Someone with three updates and
    // someone with sixty are making very different decisions about whether to
    // start now, and the run is one they have to sit through.
    body: (count) =>
      count === 0
        ? 'No games in your library have a newer version right now.'
        : `Walk through the ${count} ${count === 1 ? 'game' : 'games'} with a newer version and queue each download. You can stop at any point.`,
    disabled: (count) => count === 0,
  },
]

const REQUEST_GAP_MS = 1000

// Several library records can share the same F95 thread.
function libraryThreadIds(games) {
  return [...new Set(games
    .map(game => String(game.f95_id || game.f95Id || ''))
    .filter(id => /^[1-9]\d*$/.test(id)))]
}

export default function LibraryUpdateModal({
  open,
  updateCount = 0,
  onChoose,   // (id: 'metadata' | 'client' | 'games') => void
  onClose,
}) {
  const [changelogs, setChangelogs] = useState(null)
  const activeRun = useRef(null)

  // The summary belongs to this opening of the Updates chooser.
  function close() {
    if (activeRun.current) return
    setChangelogs(null)
    onClose?.()
  }

  // Finish the current fetch so a completed snapshot is still saved.
  function stop() {
    if (!activeRun.current) return
    activeRun.current.stop = true
    setChangelogs(progress => ({ ...progress, stopping: true }))
  }

  // Use the same authenticated thread fetch and SQLite writer as About and
  // the update picker, one request at a time.
  async function refreshChangelogs() {
    if (activeRun.current) return
    const run = { stop: false }
    activeRun.current = run
    const progress = { total: 0, checked: 0, saved: 0, empty: 0, failed: 0, busy: true, message: '' }
    setChangelogs({ ...progress })

    let threadIds = []
    try {
      // Read the library independently of the current install-state filter.
      const games = await window.electronAPI.getGames({ includeUninstalled: true, options: { skipPathValidation: true } })
      threadIds = libraryThreadIds(games)
      progress.total = threadIds.length
      if (!progress.total) progress.message = 'No F95-linked games in your library.'
    } catch {
      progress.message = 'Could not read the library.'
    }

    if (progress.total && !run.stop) setChangelogs({ ...progress })

    let reuseSession = false
    for (const threadId of threadIds) {
      if (run.stop) break
      let result
      try {
        result = await window.electronAPI.updateLinksGet({ threadId, force: true, reuseSession })
      } catch {
        // A single unreachable thread must not discard the rest of the batch.
      }
      progress.checked += 1
      if (result?.ok) reuseSession = true
      if (result?.ok && result.changelogSaved) {
        if (result.changelog) progress.saved += 1
        else progress.empty += 1
      } else {
        progress.failed += 1
      }

      if (['NO_SESSION', 'NOT_LOGGED_IN'].includes(result?.code)) {
        progress.message = 'Sign in to F95zone in Settings to continue.'
      } else if (result?.code === 'RATE_LIMITED') {
        progress.message = 'F95zone is limiting requests. Try again later.'
      }
      if (progress.message || run.stop) break

      setChangelogs({ ...progress })
      if (progress.checked < progress.total) await new Promise(resolve => setTimeout(resolve, REQUEST_GAP_MS))
    }

    activeRun.current = null
    if (run.stop && progress.checked < progress.total) progress.message = 'Stopped.'
    setChangelogs({ ...progress, busy: false })
  }

  useEscapeKey(close, open)

  if (!open) return null

  return (
    <div
      className="fixed inset-0 z-[200] flex items-center justify-center p-4"
      style={{ background: 'rgba(8,10,15,0.6)', backdropFilter: 'blur(4px)' }}
      onClick={(event) => { if (event.target === event.currentTarget) close() }}
    >
      <div
        className="bg-secondary border border-border rounded shadow-xl w-full"
        style={{ maxWidth: 480 }}
      >
        <div className="px-5 pt-5 pb-3">
          <h2 className="text-lg font-semibold">Updates</h2>
          <p className="text-sm" style={{ color: 'var(--color-muted)' }}>
            What would you like to update?
          </p>
        </div>

        <div className="px-5 pb-4 flex flex-col gap-2">
          {ACTIONS.map((action) => {
            const disabled = Boolean(changelogs?.busy || action.disabled?.(updateCount))
            const body = typeof action.body === 'function' ? action.body(updateCount) : action.body
            return (
              <button
                key={action.id}
                type="button"
                disabled={disabled}
                onClick={action.id === 'changelogs' ? refreshChangelogs : () => {
                  setChangelogs(null)
                  onChoose?.(action.id)
                }}
                // Each card starts its own action. Keep wrapped text aligned with its title.
                className={`flex items-start gap-3 p-3 border border-border rounded text-left transition-colors ${
                  disabled
                    ? 'opacity-50 cursor-not-allowed'
                    : 'hover:bg-primary hover:border-accent/50'
                }`}
              >
                <span
                  className="shrink-0 h-8 w-8 inline-flex items-center justify-center rounded"
                  style={{ background: 'var(--color-primary)' }}
                >
                  <i className={`fas ${action.icon} text-sm`} aria-hidden="true"></i>
                </span>
                <span className="min-w-0">
                  <span className="block font-medium flex items-center gap-2">
                    {action.title}
                    {action.id === 'games' && updateCount > 0 && (
                      <span
                        className="text-[11px] px-1.5 py-0.5 rounded"
                        style={{ background: 'var(--color-primary)', color: 'var(--color-muted)' }}
                      >
                        {updateCount}
                      </span>
                    )}
                  </span>
                  <span className="block text-xs mt-0.5" style={{ color: 'var(--color-muted)' }}>
                    {body}
                  </span>
                </span>
              </button>
            )
          })}
        </div>

        {changelogs && (
          <div role="status" className="px-5 pb-4 text-sm">
            {changelogs.busy && changelogs.total > 0 && (
              <progress aria-label="F95 changelog refresh" className="block w-full mb-2" value={changelogs.checked} max={changelogs.total} />
            )}
            {changelogs.total > 0 && (
              <div>{changelogs.checked}/{changelogs.total} checked · {changelogs.saved} saved · {changelogs.empty} without changelog · {changelogs.failed} failed</div>
            )}
            {changelogs.busy && changelogs.total === 0 && <div>Reading library…</div>}
            {changelogs.message && <div className="mt-1">{changelogs.message}</div>}
          </div>
        )}

        <div className="px-5 pb-5 flex justify-end">
          <button
            type="button"
            onClick={changelogs?.busy ? stop : close}
            disabled={changelogs?.stopping}
            className="px-4 py-2 border border-border rounded hover:bg-primary disabled:opacity-50"
          >
            {changelogs?.busy ? (changelogs.stopping ? 'Stopping…' : 'Stop after current') : changelogs ? 'Done' : 'Cancel'}
          </button>
        </div>
      </div>
    </div>
  )
}
