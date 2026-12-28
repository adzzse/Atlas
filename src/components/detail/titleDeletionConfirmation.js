export function titleDeletionConfirmation(game, moveToWishlist, { runDialogAction, showAlert, onSuccess }) {
  const paths = (game.versions || []).map(version => version.game_path).filter(Boolean)
  const pathList = paths.length ? `\n\nFolders to delete:\n${paths.join('\n')}` : '\n\nNo linked folders were found.'
  return {
    title: moveToWishlist ? 'Delete files and move to Wishlist' : 'Delete title and files',
    body: moveToWishlist
      ? `Remove "${game.title}" from the Library and permanently delete all linked game folders, including any saves and mods stored there? The title will be added to Wishlist.${pathList}`
      : `Delete "${game.title}" and all linked files from disk?${pathList}\n\nThis cannot be undone.`,
    confirmLabel: moveToWishlist ? 'Delete Files and Move to Wishlist' : 'Delete Everything',
    tone: 'danger',
    checkboxLabel: 'Also delete the remaining artwork folder, including custom files inside it',
    onConfirm: async (deleteArtworkFolder) => {
      let result
      await runDialogAction(async () => {
        result = await window.electronAPI.deleteTitle({ recordId: game.record_id, deleteFiles: true, moveToWishlist, deleteArtworkFolder })
        if (result.success) onSuccess?.()
      })
      if (!result.success) showAlert(moveToWishlist ? 'Could not move title to Wishlist' : 'Delete failed', result.error || 'Unknown error')
    },
  }
}
