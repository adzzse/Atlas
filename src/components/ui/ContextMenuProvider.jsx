import { createContext, useCallback, useContext, useMemo, useState } from 'react'
import ConfirmModal from './ConfirmModal.jsx'
import ContextMenu from './ContextMenu.jsx'

const ContextMenuContext = createContext({})

// Each Atlas window owns one menu so a click can replace a menu across views
// and every action uses the window's theme and existing IPC dispatch.
export function ContextMenuProvider({ children }) {
  const [menu, setMenu] = useState(null)
  const [error, setError] = useState(null)

  // Snapshot the items with the pointer position because a game card can
  // cycle away from the clicked preview while the menu is still open.
  const openMenu = useCallback((event, items, onAction) => {
    if (!items.length) return
    event?.preventDefault()
    event?.stopPropagation()
    setMenu({ x: event?.clientX ?? 0, y: event?.clientY ?? 0, items, onAction })
  }, [])

  // Keyboard and pointer dismissal share this path so a viewer can clear
  // its portaled menu before the image it belongs to is unmounted.
  const closeMenu = useCallback(() => setMenu(null), [])
  const menuControls = useMemo(() => ({ openMenu, closeMenu }), [openMenu, closeMenu])

  // The game menu can perform optimistic updates before dispatch. The image
  // and collection menus share the main-process routes directly.
  const runAction = async (data) => {
    const title = data.action === 'imageContext' ? 'Image action failed' : 'Menu action failed'
    try {
      const dispatch = menu?.onAction || window.electronAPI?.runContextAction
      const result = await dispatch?.(data)
      if (result?.success === false) setError({ title, body: result.error || 'Unknown error' })
    } catch (err) {
      setError({ title, body: err.message || 'Unknown error' })
    }
  }

  return (
    <ContextMenuContext.Provider value={menuControls}>
      {children}
      {menu && (
        <ContextMenu
          open
          x={menu.x}
          y={menu.y}
          items={menu.items}
          onClose={closeMenu}
          onAction={runAction}
        />
      )}
      {error && (
        <div className="fixed inset-0 z-[3002]">
          <ConfirmModal open alert title={error.title} body={error.body} onCancel={() => setError(null)} />
        </div>
      )}
    </ContextMenuContext.Provider>
  )
}

// Standalone detail components also render inside tests without a window host.
export function useContextMenu() {
  return useContext(ContextMenuContext)
}
