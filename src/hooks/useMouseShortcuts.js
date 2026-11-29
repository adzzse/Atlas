import { useEffect } from 'react'
import { comboFromMouseEvent } from '../lib/keyboardShortcuts.js'

// Windows delivers some side buttons only to Electron. Use the same bindings
// and modal guard for those commands and the DOM events on other platforms.
export function useMouseShortcuts(shortcutIndex, runShortcut) {
  useEffect(() => {
    const dispatch = (combo, event) => {
      const actionId = shortcutIndex[combo]
      if (!actionId) return
      event?.preventDefault()
      // Full-screen Atlas dialogs may have a backdrop without an ARIA role.
      if (document.querySelector('[role="dialog"], [aria-modal="true"], .fixed.inset-0')) return
      runShortcut(actionId)
    }
    const handleMouseDown = (event) => dispatch(comboFromMouseEvent(event), event)
    const unsubscribe = window.electronAPI?.onNavigateHistory?.((direction) => {
      if (direction === 'back') dispatch('Mouse3')
      else if (direction === 'forward') dispatch('Mouse4')
    })
    window.addEventListener('mousedown', handleMouseDown, true)
    return () => {
      window.removeEventListener('mousedown', handleMouseDown, true)
      unsubscribe?.()
    }
  }, [shortcutIndex, runShortcut])
}
