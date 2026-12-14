import { useCallback } from 'react'
import { useOpenContextMenu } from '../components/ui/ContextMenuProvider.jsx'
import { buildImageContextMenu, getContextImageSrc } from '../utils/imageContextMenu.js'

// Main and Properties windows have separate menu hosts. Read the closest
// one so images in either window use the same controls and source handling.
export function useImageContextMenu() {
  const openMenu = useOpenContextMenu()
  return useCallback((event) => {
    const items = buildImageContextMenu(getContextImageSrc(event.currentTarget))
    openMenu?.(event, items)
  }, [openMenu])
}
