// @vitest-environment jsdom
import { test, expect, afterEach, beforeEach, vi } from 'vitest'
import { useState } from 'react'
import { act, render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react'

import LibraryUpdateModal from '../src/components/ui/LibraryUpdateModal.jsx'
import LibraryTaskProgress from '../src/components/ui/LibraryTaskProgress.jsx'
import useF95ChangelogRefresh from '../src/hooks/useF95ChangelogRefresh.js'
import UpdateAllSession from '../src/components/downloads/UpdateAllSession.jsx'

// ── The frame around the run, asserted where it is actually built ────────────
//
// updateAllQueue.js is unit tested next door and is NOT the whole story: the
// counters are computed there but PRINTED here, the skip button is what calls
// advanceQueue, and "the run keeps its own list" is a property of this
// component's effect rather than of any function. A pure test cannot see any of
// that.

afterEach(cleanup)

const game = (id, title) => ({
  record_id: id,
  title,
  isUpdateAvailable: true,
  f95_id: 1000 + id,
})

beforeEach(() => {
  // updateLinksGet is called twice per game here: once by the modal for the
  // game on screen, once by the session warming the next one. Both resolve to a
  // thread with no usable mirrors, which is a real outcome and keeps these
  // tests on the frame rather than on the mirror list.
  window.electronAPI = {
    updateLinksGet: vi.fn().mockResolvedValue({ ok: true, links: [], threadId: 1 }),
    openExternalUrl: vi.fn(),
    getGames: vi.fn().mockResolvedValue([]),
  }
})

test('the chooser disables the run when nothing has an update', () => {
  const onChoose = vi.fn()
  render(<LibraryUpdateModal open updateCount={0} onChoose={onChoose} onClose={() => {}} />)

  const card = screen.getByText('Update all games').closest('button')
  expect(card.disabled).toBe(true)
  fireEvent.click(card)
  expect(onChoose).not.toHaveBeenCalled()
})

test('the chooser reports each choice by id', () => {
  const onChoose = vi.fn()
  render(<LibraryUpdateModal open updateCount={4} onChoose={onChoose} onClose={() => {}} />)

  fireEvent.click(screen.getByText('Check for client updates').closest('button'))
  expect(onChoose).toHaveBeenCalledWith('client')

  fireEvent.click(screen.getByText('Update all games').closest('button'))
  expect(onChoose).toHaveBeenCalledWith('games')

  fireEvent.click(screen.getByText('Refresh library metadata').closest('button'))
  expect(onChoose).toHaveBeenCalledWith('metadata')

  fireEvent.click(screen.getByRole('button', { name: /Refresh F95 changelogs/ }))
  expect(onChoose).toHaveBeenCalledWith('changelogs')
  expect(window.electronAPI.getGames).not.toHaveBeenCalled()
})

// Mount the chooser and shared progress bar with an App-owned refresh, so
// closing the chooser leaves both the request and the rest of the UI usable.
function ChangelogHarness({ toast }) {
  const [open, setOpen] = useState(true)
  const [showLibrary, setShowLibrary] = useState(false)
  const { progress, refresh, stop } = useF95ChangelogRefresh(toast)
  return (
    <>
      <button onClick={() => setOpen(true)}>Open Updates</button>
      <button onClick={() => setShowLibrary(true)}>Open Library</button>
      {showLibrary && <h2>Library contents</h2>}
      <LibraryUpdateModal
        open={open}
        changelogBusy={Boolean(progress)}
        onClose={() => setOpen(false)}
        onChoose={() => {
          setOpen(false)
          refresh()
        }}
      />
      <LibraryTaskProgress progress={progress} countLabel="Thread" onCancel={stop} cancelLabel="Stop after current" />
    </>
  )
}

// Flush the library read and start its first request before inspecting progress.
async function startBackgroundRefresh(toast) {
  render(<ChangelogHarness toast={toast} />)
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Refresh F95 changelogs/ })) })
}

test('F95 refresh closes Updates and keeps progress visible while the library is usable', async () => {
  const toast = { warning: vi.fn(), info: vi.fn() }
  window.electronAPI.updateLinksGet
    .mockResolvedValueOnce({ ok: true, changelog: 'Fixed saves', changelogSaved: true })
    .mockResolvedValueOnce({ ok: true, changelog: '', changelogSaved: true })
    .mockResolvedValueOnce({ ok: false, error: 'Cannot read the first post.' })
  vi.useFakeTimers()
  try {
    window.electronAPI.getGames.mockResolvedValueOnce([
      { f95_id: 42, isUpdateAvailable: false },
      { f95Id: '42', isUpdateAvailable: false },
      { f95_id: 73, title: 'Empty game', isUpdateAvailable: false, hasInstalledVersion: false },
      { f95_id: 99, title: 'Failed game', isUpdateAvailable: false },
      { title: 'Manual game' },
    ])
    await startBackgroundRefresh(toast)
    expect(screen.queryByText('What would you like to update?')).toBeNull()
    expect(screen.getByRole('status').textContent).toContain('Thread 1/3')
    fireEvent.click(screen.getByRole('button', { name: 'Open Library' }))
    expect(screen.getByRole('heading', { name: 'Library contents' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Open Updates' }))
    expect(screen.getByRole('button', { name: /Refresh F95 changelogs/ }).disabled).toBe(true)
    expect(screen.getByRole('button', { name: /Check for client updates/ }).disabled).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))

    expect(window.electronAPI.getGames).toHaveBeenCalledExactlyOnceWith({ includeUninstalled: true, options: { skipPathValidation: true } })
    expect(window.electronAPI.updateLinksGet).toHaveBeenCalledTimes(1)
    await act(async () => { await vi.runAllTimersAsync() })

    expect(window.electronAPI.updateLinksGet.mock.calls).toEqual([
      [{ threadId: '42', force: true, reuseSession: false }],
      [{ threadId: '73', force: true, reuseSession: true }],
      [{ threadId: '99', force: true, reuseSession: true }],
    ])
    expect(screen.queryByRole('status')).toBeNull()
    const message = toast.warning.mock.calls[0][1].message
    expect(message).toContain('3/3 checked · 1 saved · 1 without changelog · 1 failed')
    expect(message).toContain('Without changelog: Empty game')
    expect(message).toContain('Failed game — Cannot read the first post.')
  } finally {
    vi.useRealTimers()
  }
})

test.each([
  ['NO_SESSION', /sign in to F95zone/i],
  ['RATE_LIMITED', /limiting requests/i],
])('the changelog batch stops when F95 returns %s', async (code, message) => {
  const toast = { warning: vi.fn(), info: vi.fn() }
  window.electronAPI.updateLinksGet.mockResolvedValueOnce({ ok: false, code })
  window.electronAPI.getGames.mockResolvedValueOnce([game(1, 'Alpha'), game(2, 'Beta')])
  await startBackgroundRefresh(toast)
  expect(toast.warning.mock.calls[0][1].message).toMatch(message)
  expect(toast.warning.mock.calls[0][1].message).toContain('1/2 checked')
  expect(window.electronAPI.updateLinksGet).toHaveBeenCalledOnce()
})

test('Stop lets the current changelog finish without starting another', async () => {
  const toast = { warning: vi.fn(), info: vi.fn() }
  let finish
  window.electronAPI.updateLinksGet.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  window.electronAPI.getGames.mockResolvedValueOnce([game(1, 'Alpha'), game(2, 'Beta')])
  await startBackgroundRefresh(toast)
  fireEvent.click(screen.getByRole('button', { name: 'Stop after current' }))
  await act(async () => { finish({ ok: true, changelog: 'Saved', changelogSaved: true }) })
  expect(toast.info.mock.calls[0][1].message).toContain('1/2 checked')
  expect(toast.info.mock.calls[0][1].message).toContain('Stopped.')
  expect(window.electronAPI.updateLinksGet).toHaveBeenCalledOnce()
})

test('the run prints its position and how many are left', async () => {
  render(<UpdateAllSession open games={[game(1, 'Alpha'), game(2, 'Beta'), game(3, 'Gamma')]} onClose={() => {}} />)

  await screen.findByText('Update Alpha')
  expect(screen.getByText(/Game 1 of 3/)).toBeTruthy()
  expect(screen.getByText(/3 left/)).toBeTruthy()
})

test('Skip advances to the next game without queueing a download', async () => {
  const onQueued = vi.fn()
  render(
    <UpdateAllSession
      open
      games={[game(1, 'Alpha'), game(2, 'Beta')]}
      onClose={() => {}}
      onQueued={onQueued}
    />,
  )

  await screen.findByText('Update Alpha')
  fireEvent.click(screen.getByText('Skip'))

  await screen.findByText('Update Beta')
  expect(screen.getByText(/Game 2 of 2/)).toBeTruthy()
  expect(screen.getByText(/1 left/)).toBeTruthy()
  expect(onQueued).not.toHaveBeenCalled()
})

test('stopping ends the run and says the queued downloads keep going', async () => {
  const onClose = vi.fn()
  render(<UpdateAllSession open games={[game(1, 'Alpha'), game(2, 'Beta')]} onClose={onClose} />)

  await screen.findByText('Update Alpha')
  fireEvent.click(screen.getByText('Stop checking'))

  await screen.findByText('Stopped checking for updates')
  // The whole reason this sentence exists: "Stop" reasonably reads as stopping
  // everything, including the transfers the user just spent ten minutes
  // starting.
  expect(screen.getByText(/Downloads already queued keep going/)).toBeTruthy()
  // Two, not one. The game on screen when Stop was pressed was not dealt with
  // either, and counting it as checked would overstate what the run did.
  expect(screen.getByText(/2/)).toBeTruthy()
  expect(screen.getByText(/games were/)).toBeTruthy()
  // Ending the run is not the same as dismissing the summary — the summary is
  // the only place the user finds out what the run did.
  expect(onClose).not.toHaveBeenCalled()

  fireEvent.click(screen.getByText('Done'))
  expect(onClose).toHaveBeenCalled()
})

test('working through every game reports finished rather than stopped', async () => {
  render(<UpdateAllSession open games={[game(1, 'Alpha')]} onClose={() => {}} />)

  await screen.findByText('Update Alpha')
  fireEvent.click(screen.getByText('Skip'))

  await screen.findByText('Finished checking for updates')
})

test('the run keeps its own list when the library refetches under it', async () => {
  // The library refetches after every queued download, and isUpdateAvailable
  // flips off for the game just dealt with. A reactive queue would renumber
  // itself mid-run: the counter would go backwards and games already handled
  // would reappear.
  const { rerender } = render(
    <UpdateAllSession open games={[game(1, 'Alpha'), game(2, 'Beta')]} onClose={() => {}} />,
  )

  await screen.findByText('Update Alpha')
  rerender(<UpdateAllSession open games={[game(2, 'Beta')]} onClose={() => {}} />)

  await waitFor(() => expect(screen.getByText(/Game 1 of 2/)).toBeTruthy())
  expect(screen.getByText('Update Alpha')).toBeTruthy()
})

test('the next game is warmed while the user works on the current one', async () => {
  render(<UpdateAllSession open games={[game(1, 'Alpha'), game(2, 'Beta')]} onClose={() => {}} />)

  await screen.findByText('Update Alpha')
  await waitFor(() =>
    expect(window.electronAPI.updateLinksGet).toHaveBeenCalledWith({ threadId: 1002, force: false }),
  )
})
