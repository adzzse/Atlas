import { useEffect } from 'react'
import { comboFromMouseEvent } from '../lib/keyboardShortcuts.js'

export const MOUSE_BACK_EVENT = 'atlas-mouse-back'
const EMPTY_SHORTCUT_INDEX = {}

// Windows delivers some side buttons only to Electron. Route both native and
// DOM input through the viewer first, then through the window's bindings.
export function useMouseShortcuts(shortcutIndex = EMPTY_SHORTCUT_INDEX, runShortcut) {
  useEffect(() => {
    const dispatch = (combo, event) => {
      // The physical Back button can dismiss a viewer without touching page
      // history or consulting the configurable bindings behind that overlay.
      if (combo === 'Mouse3' && !window.dispatchEvent(new Event(MOUSE_BACK_EVENT, { cancelable: true }))) {
        event?.preventDefault()
        return
      }
      const actionId = shortcutIndex[combo]
      if (!actionId) return
      event?.preventDefault()
      // Full-screen Atlas dialogs may have a backdrop without an ARIA role.
      if (document.querySelector('[role="dialog"], [aria-modal="true"], .fixed.inset-0')) return
      runShortcut(actionId)
    }
    const handleMouseDown = (event) => {
      // Links and release controls retain the browser's normal middle-click action.
      if (event.button === 1 && event.target?.closest?.('a, button, input, textarea, select, [role="button"], [contenteditable="true"]')) return
      if (!event.defaultPrevented) dispatch(comboFromMouseEvent(event), event)
    }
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
