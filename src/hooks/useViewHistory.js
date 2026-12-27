import { useCallback, useEffect, useRef, useState } from 'react'
import { backToView, createHistory, currentSnapshot, goBack, goForward, loadHistory, pushSnapshot, saveHistory } from '../lib/navigationHistory.js'

// Record committed view state so implicit transitions and live filter edits
// share the same history as the sidebar actions and shortcuts.
export function useViewHistory(snapshot, applySnapshot) {
  const [history, setHistory] = useState(() => loadHistory() ?? createHistory())
  const bootSnapshot = useRef(currentSnapshot(history))
  const [ready, setReady] = useState(!bootSnapshot.current)
  const restoring = useRef(false)

  useEffect(() => {
    if (!ready) return
    const replaceCurrent = restoring.current
    restoring.current = false
    setHistory((previous) => {
      if (!replaceCurrent) return pushSnapshot(previous, snapshot)
      // A restore can normalize an old or unavailable page. Keep its slot
      // and the forward branch even if the restored view has a different key.
      const entries = previous.entries.slice()
      entries[previous.index] = snapshot
      return { entries, index: previous.index }
    })
  }, [ready, snapshot, history.index])

  useEffect(() => {
    if (ready) saveHistory(history)
  }, [ready, history])

  // Browse access depends on startup config, so wait before reopening a page.
  const restoreOnBoot = useCallback((browseAvailable, savedFilters) => {
    if (!bootSnapshot.current) return
    const entry = bootSnapshot.current
    bootSnapshot.current = null
    restoring.current = true
    applySnapshot(entry, browseAvailable, savedFilters, true)
    setReady(true)
  }, [applySnapshot])

  // Update the index before applying the snapshot so Back and Forward share
  // the same replay path for buttons and shortcuts.
  const navigate = useCallback((step) => {
    if (!ready) return false
    const result = step(history)
    if (!result) return false
    restoring.current = true
    setHistory(result.history)
    applySnapshot(result.snapshot)
    return true
  }, [applySnapshot, history, ready])

  return {
    restoreOnBoot,
    handleGoBack: useCallback(() => navigate(goBack), [navigate]),
    handleGoForward: useCallback(() => navigate(goForward), [navigate]),
    handleBackToView: useCallback(() => navigate(backToView), [navigate]),
  }
}
