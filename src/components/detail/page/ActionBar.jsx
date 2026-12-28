import { useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { LAUNCH_STATE, ACTION_BTN, STEAM_GREEN, STEAM_BLUE, STEAM_YELLOW, STEAM_GRAY, iconBtn, resolveActionBarRoutes } from './gameDetailUtils.js'
import ConfirmModal from '../../ui/ConfirmModal.jsx'
import ContextMenu from '../../ui/ContextMenu.jsx'
import GogIcon from '../../ui/GogIcon.jsx'
import SplitButtonMenu from './SplitButtonMenu.jsx'

const TOOLBAR_PREFERENCE_KEY = 'atlasDetailToolbarButtons'
const DEFAULT_TOOLBAR_BUTTONS = ['wishlist', 'favorite', 'website', 'folder']
const TOOLBAR_BUTTONS = {
  wishlist: { label: 'Wishlist', icon: 'fas fa-bookmark' },
  favorite: { label: 'Favorite', icon: 'far fa-heart' },
  website: { label: 'Website', icon: 'fas fa-external-link-alt' },
  folder: { label: 'Open Game Folder', icon: 'fas fa-folder-open' },
  properties: { label: 'Properties', icon: 'fas fa-sliders-h' },
  refreshMedia: { label: 'Refresh Media', icon: 'fas fa-sync-alt' },
  steam: { label: 'Open in Steam', icon: 'fab fa-steam' },
  gog: { label: 'Open on GOG', icon: 'fas fa-store' },
  about: { label: 'About & Description', icon: 'fas fa-info-circle' },
  blacklist: { label: 'Blacklist', icon: 'fas fa-ban', danger: true },
  uninstall: { label: 'Uninstall game files', icon: 'fas fa-hard-drive', danger: true },
  uninstallSteam: { label: 'Uninstall from Steam', icon: 'fas fa-unlink', danger: true },
  remove: { label: 'Delete Files and Move to Wishlist', icon: 'fas fa-minus-circle', danger: true },
  delete: { label: 'Delete Title and Files', icon: 'fas fa-trash-alt', danger: true },
}

// An empty array is a valid preference: the overflow remains available even
// when the user removes every shortcut.
const loadToolbarButtons = () => {
  try {
    const saved = JSON.parse(globalThis.localStorage.getItem(TOOLBAR_PREFERENCE_KEY))
    if (Array.isArray(saved)) return saved.filter((id) => Object.hasOwn(TOOLBAR_BUTTONS, id))
  } catch {
    // Missing storage or an unreadable preference should leave the bar usable.
  }
  return DEFAULT_TOOLBAR_BUTTONS
}

export default function ActionBar({
  game, actionVersion, latestVersion, canLaunch,
  canInstallFromDetail = false,
  onSteamInstall = null,
  onInstallSelectedSteamVersion = null,
  // Opens the source picker. Only ever called when there is more than one
  // source; with exactly one, the button goes straight there instead.
  onOpenInstallSources = null,
  onGogInstall = null,
  // Resolved by the caller via installSources.js, because it needs
  // Metadata.sourceOrder and the game's ids. Passed in rather than derived here
  // so ActionBar holds no copy of the rule -- the previous version derived
  // `steamInstallCta` in this body, and that second copy is what actually drove
  // the button and hid the mirrors.
  installSources = [],
  onAddToLibrary = null, addToLibraryBusy = false,
  canManageWishlist = false, isWishlisted = false, wishlistBusy = false,
  canBlacklist = false, blacklistBusy = false, onBlacklist = null,
  canManageFavorite = false, isFavorite = false, favoriteBusy = false,
  launchState, isRefreshingMedia, canManageLocalTitle = true,
  onLaunch, playOpensPicker = false, onOpenProperties, onToggleWishlist, onRefreshMedia, onOpenLinuxLaunchOptions = null,
  onOpenWebsite, onOpenFolder, onOpenSteam, onOpenGog, onUninstallSteam, onUninstall, onToggleFavorite, onToggleLocalImport,
  onRemoveTitle, onDeleteTitle, onBack, onToggleEditLayout, editingLayout = false,
  onToggleInfo, showInfo = false, showBack = false,
  // Opens the mirror picker. Falls back to the old behaviour when the
  // caller has not wired it, so the button is never dead.
  onOpenUpdate = null,
}) {
  // Routing lives in gameDetailUtils.resolveActionBarRoutes so it is asserted
  // rather than expressed as a chain of || inside JSX — see the note there on
  // how the local import panel came to be unreachable.
  const routes = resolveActionBarRoutes({
    canLaunch,
    canInstallFromDetail,
    canManageLocalTitle,
    canManageWishlist,
    hasOpenUpdate: Boolean(onOpenUpdate),
    hasLocalImport: typeof onToggleLocalImport === 'function',
    installSources,
  })
  const showInstallCta = routes.showInstallCta
  // One lookup, so the handler and the label cannot disagree. They used to:
  // the click went through `installRoute` and the label through a separate
  // `steamInstallCta` expression, and only the latter decided whether the
  // button wore a Steam glyph.
  const INSTALL_HANDLERS = {
    mirrors: onOpenUpdate,
    steam: onSteamInstall,
    gog: onGogInstall,
    picker: onOpenInstallSources,
    localImport: onToggleLocalImport,
  }
  const onInstallCta = INSTALL_HANDLERS[routes.installRoute] || onToggleLocalImport
  // Manual install lives behind a caret rather than in a button of its own: it is
  // a real route into the library but not the common one, and a full-size button
  // of its own competed with the primary action for attention and width.
  //
  // The caret hangs off UPDATE when there is one, because that is the rightmost
  // primary action and the two are the same kind of thing -- get a new build in.
  // With no UPDATE it hangs off PLAY/INSTALL instead, and takes that button's
  // colour, so it is green beside PLAY and accent beside INSTALL or UPDATE.
  const showInstallMenu = routes.showInstallMenu
  const showLinuxLaunchOptions = canLaunch && !showInstallCta && typeof onOpenLinuxLaunchOptions === 'function'
  const caretHost = showLinuxLaunchOptions ? 'primary' : !showInstallMenu ? 'none' : game.isUpdateAvailable ? 'update' : 'primary'
  // ── Download Version ──────────────────────────────────────────────────────
  //
  // Opens the same downloads modal the UPDATE button does: every build and
  // mirror the thread offers, so a different version can be fetched over one
  // already installed.
  //
  // Without this the modal is unreachable for an installed title with no
  // pending update. showInstallCta is `!canLaunch && canInstallFromDetail`, so
  // an installed game gets PLAY instead of INSTALL, and the only other door --
  // the UPDATE button -- renders only when game.isUpdateAvailable. Installing a
  // DIFFERENT version of something you already have was therefore impossible
  // from this page.
  //
  // It goes straight to the downloads modal rather than through the source
  // picker even when Steam or GOG are also available: the picker answers "where
  // should this come from", and this item has already answered it. Steam and GOG
  // remain reachable through the primary button.
  //
  // UpdateModal reads both thread ids and shows its own error when neither is
  // present, so the entry is disabled rather than hidden for a title with no
  // thread -- the route exists, this title just cannot take it, and the
  // description says so.
  const hasThread = Boolean(game?.f95_id || game?.f95Id || game?.lc_id || game?.lcId || game?.lewdCornerId)
  const canDownloadVersion = typeof onOpenUpdate === 'function' && hasThread
  // The panel picks its own mode -- 'Install / Import Files' for
  // a catalog row, 'Update / Import Files' for a library title -- from
  // canManageWishlist, so a single handler serves both and only the wording here
  // differs.
  const installMenuItems = showInstallMenu ? [
    // Play stays available for the other builds without hiding this Steam install.
    {
      id: 'install-selected-steam-version',
      label: 'Install Selected Steam Version',
      icon: 'fab fa-steam',
      onSelect: onInstallSelectedSteamVersion,
    },
    {
      id: 'download-version',
      label: 'Download Version',
      description: canDownloadVersion
        ? 'Pick a build and mirror from the thread, including one you do not have yet.'
        : 'No thread is linked to this title, so there are no builds to list.',
      icon: 'fas fa-cloud-arrow-down',
      disabled: !canDownloadVersion,
      onSelect: canDownloadVersion ? onOpenUpdate : undefined,
    },
    {
      id: 'manual-install',
      label: 'Manual Install',
      description: canManageWishlist
        ? 'Install from an archive, folder, or executable you already have.'
        : 'Add or replace a version from an archive, folder, or executable.',
      icon: 'fas fa-file-import',
      onSelect: onToggleLocalImport,
    },
    ...(onAddToLibrary ? [{
      id: 'add-uninstalled',
      label: 'Add to Library (Uninstalled)',
      description: 'Keep this title in your Library without downloading game files.',
      icon: 'fas fa-plus',
      disabled: addToLibraryBusy,
      onSelect: onAddToLibrary,
    }] : []),
  ].filter((item) => item.id !== 'install-selected-steam-version' || item.onSelect) : []
  if (showLinuxLaunchOptions) installMenuItems.unshift({
    id: 'linux-launch-options',
    label: 'Linux launch options',
    description: 'Choose Wine, Proton, or native launch settings for this title.',
    icon: 'fas fa-gears',
    onSelect: onOpenLinuxLaunchOptions,
  })
  // The INSTALL button is an INSTALL button. It used to become a Steam handoff
  // whenever a Steam mapping existed -- glyph and all -- which both hid the
  // other sources and told the user the decision had already been made. The
  // glyph is now shown only when Steam is genuinely the ONLY way in, because
  // then it is a description rather than an override.
  const soleSource = routes.installSources.length === 1 ? routes.installSources[0] : null

  const playBg =
    showInstallCta ? 'var(--color-detail-accent)'
    : launchState === LAUNCH_STATE.LAUNCHING ? STEAM_YELLOW
    : launchState === LAUNCH_STATE.RUNNING ? STEAM_BLUE
    : !canLaunch ? STEAM_GRAY
    : STEAM_GREEN

  const playColor =
    showInstallCta ? 'var(--color-detail-accent-text)'
    : launchState === LAUNCH_STATE.RUNNING ? 'var(--color-detail-accent-text)'
    : !canLaunch ? 'var(--color-muted)'
    : 'var(--color-detail-play-text)'

  const playLabel =
    showInstallCta && soleSource?.id === 'steam'
      ? <span style={{ display: 'flex', alignItems: 'center', gap: 7 }}><i className="fab fa-steam" style={{ fontSize: 12 }}></i>INSTALL</span>
    : showInstallCta
      ? <span style={{ display: 'flex', alignItems: 'center', gap: 7 }}><i className="fas fa-download" style={{ fontSize: 11 }}></i>INSTALL</span>
    : launchState === LAUNCH_STATE.LAUNCHING
      ? <span style={{ display: 'flex', alignItems: 'center', gap: 7 }}><i className="fas fa-circle-notch fa-spin" style={{ fontSize: 11 }}></i>LAUNCHING</span>
    : launchState === LAUNCH_STATE.RUNNING
      ? <span style={{ display: 'flex', alignItems: 'center', gap: 7 }}><i className="fas fa-circle" style={{ fontSize: 9, color: 'var(--color-success)' }}></i>RUNNING</span>
    : <span style={{ display: 'flex', alignItems: 'center', gap: 7 }}><i className="fas fa-play" style={{ fontSize: 11 }}></i>PLAY</span>

  const [toolbarButtons, setToolbarButtons] = useState(loadToolbarButtons)
  const [draftButtons, setDraftButtons] = useState(null)
  const [menuOpen, setMenuOpen] = useState(false)
  const moreButtonRef = useRef(null)

  // Return to the control that opened the editor, even if all shortcuts are hidden.
  const closeCustomizer = () => {
    setDraftButtons(null)
    moreButtonRef.current?.focus()
  }

  // Save on confirmation so closing or canceling the editor discards the draft.
  const saveToolbarButtons = () => {
    try {
      globalThis.localStorage.setItem(TOOLBAR_PREFERENCE_KEY, JSON.stringify(draftButtons))
    } catch (error) {
      console.warn('Could not save detail toolbar buttons:', error)
    }
    setToolbarButtons(draftButtons)
    closeCustomizer()
  }

  // Both surfaces use the same handler and availability for each command.
  // A shortcut hidden in preferences should still work for the current title.
  const bindings = {
    wishlist: canManageWishlist && {
      onSelect: onToggleWishlist,
      label: isWishlisted ? 'Remove from Wishlist' : 'Add to Wishlist',
      icon: wishlistBusy ? 'fas fa-circle-notch fa-spin' : 'fas fa-bookmark',
      disabled: wishlistBusy,
      style: {
        ...ACTION_BTN, width: 'auto', minWidth: 146, height: 32,
        background: isWishlisted ? 'var(--color-detail-wishlist-remove)' : 'var(--color-detail-wishlist-add)',
        color: 'var(--color-detail-accent-text)',
        opacity: wishlistBusy ? 0.65 : 1, cursor: wishlistBusy ? 'wait' : 'pointer',
      },
    },
    favorite: canManageFavorite && {
      onSelect: onToggleFavorite,
      label: isFavorite ? 'Remove from Favorites' : 'Add to Favorites',
      icon: favoriteBusy ? 'fas fa-circle-notch fa-spin' : isFavorite ? 'fas fa-heart' : 'far fa-heart',
      disabled: favoriteBusy,
      pressed: isFavorite,
      style: isFavorite ? {
        color: 'var(--color-detail-favorite)',
        background: 'color-mix(in srgb, var(--color-detail-favorite) 14%, transparent)',
        borderColor: 'color-mix(in srgb, var(--color-detail-favorite) 45%, transparent)',
      } : undefined,
    },
    website: { onSelect: onOpenWebsite },
    folder: canManageLocalTitle && actionVersion && {
      onSelect: onOpenFolder,
      disabled: !onOpenFolder,
      title: onOpenFolder
        ? `Open Game Folder (${actionVersion.version || 'selected version'})`
        : 'The displayed version has no installed folder',
      hint: onOpenFolder ? undefined : 'Folder unavailable',
    },
    properties: canManageLocalTitle && { onSelect: onOpenProperties },
    refreshMedia: canManageLocalTitle && {
      onSelect: onRefreshMedia, disabled: isRefreshingMedia,
      icon: isRefreshingMedia ? 'fas fa-sync-alt fa-spin' : 'fas fa-sync-alt',
    },
    steam: { onSelect: onOpenSteam },
    gog: { onSelect: onOpenGog },
    about: {
      onSelect: onToggleInfo, pressed: showInfo,
      style: showInfo ? { background: 'var(--color-selected)' } : undefined,
    },
    blacklist: canBlacklist && {
      onSelect: onBlacklist, disabled: blacklistBusy,
      title: 'Hide this game from Browse. Undo in Settings > Blacklist.',
    },
    uninstall: onUninstall && {
      onSelect: onUninstall,
      disabled: launchState !== LAUNCH_STATE.IDLE,
      title: launchState !== LAUNCH_STATE.IDLE ? 'Close the game to uninstall' : undefined,
      hasDialog: true,
    },
    uninstallSteam: { onSelect: onUninstallSteam, hasDialog: true },
    remove: canManageLocalTitle && { onSelect: onRemoveTitle, hasDialog: true },
    delete: canManageLocalTitle && { onSelect: onDeleteTitle, hasDialog: true },
  }
  const actions = Object.entries(TOOLBAR_BUTTONS)
    .filter(([id]) => bindings[id]?.onSelect || bindings[id]?.disabled)
    .map(([id, definition]) => ({
      id,
      ...definition,
      style: definition.danger ? { color: 'var(--color-danger)' } : undefined,
      ...bindings[id],
    }))
  const hidden = actions.filter(({ id }) => !toolbarButtons.includes(id))
  const ordinary = hidden.filter(({ danger }) => !danger)
  const destructive = hidden.filter(({ danger }) => danger)
  const menuItems = [
    ...ordinary,
    ...(ordinary.length ? [{ type: 'separator' }] : []),
    ...(onToggleEditLayout ? [{
      label: editingLayout ? 'Done editing layout' : 'Edit panel layout',
      icon: 'fa-table-cells-large',
      onSelect: onToggleEditLayout,
    }] : []),
    {
      label: 'Customize toolbar',
      icon: 'fa-sliders-h',
      onSelect: () => setDraftButtons(toolbarButtons),
    },
    ...(destructive.length ? [{ type: 'separator' }, ...destructive] : []),
  ]

  return (
    <div className="sticky top-0 z-30 bg-primary border-b border-border" style={{
      boxShadow: '0 2px 12px rgba(0,0,0,0.5)',
      // Pull up over the lower edge of the hero so the key-art shows behind a
      // lightly translucent, blurred bar (Steam-style). -56 ≈ this bar's height.
      marginTop: -56,
      background: 'color-mix(in srgb, var(--color-primary, #19191c) 50%, transparent)',
      backdropFilter: 'blur(6px)',
      WebkitBackdropFilter: 'blur(6px)',
    }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '10px 16px' }}>

        {/* BACK — shown only once the bar is stuck (scrolled); before that the
            hero shows its own top-left Back button. */}
        {showBack && (
          <button
            onClick={onBack}
            title="Back"
            style={{
              ...ACTION_BTN,
              background: 'var(--color-primary, #19191c)',
              color: 'var(--color-text)',
              border: '1px solid var(--color-border)',
              gap: 7,
            }}
            onMouseEnter={(e) => { e.currentTarget.style.filter = 'brightness(1.15)' }}
            onMouseLeave={(e) => { e.currentTarget.style.filter = 'none' }}
          >
            <i className="fas fa-arrow-left" style={{ fontSize: 12 }}></i>
            <span>Back</span>
          </button>
        )}

        {/* PLAY / INSTALL. Declared as a value so the caret can wrap it without
            the markup being written out twice for the wrapped and bare cases. */}
        {(() => {
          const primaryButton = (
            <button
              onClick={showInstallCta ? onInstallCta : onLaunch}
              aria-haspopup={!showInstallCta && launchState === LAUNCH_STATE.IDLE && playOpensPicker ? 'dialog' : undefined}
              disabled={!showInstallCta && !canLaunch && launchState === LAUNCH_STATE.IDLE}
              style={{
                ...ACTION_BTN, minWidth: 130, background: playBg, color: playColor,
                cursor: showInstallCta ? 'pointer'
                  : launchState === LAUNCH_STATE.LAUNCHING ? 'wait'
                  : launchState === LAUNCH_STATE.RUNNING ? 'default'
                  : !canLaunch ? 'not-allowed' : 'pointer',
                opacity: !showInstallCta && !canLaunch && launchState === LAUNCH_STATE.IDLE ? 0.5 : 1,
              }}
              onMouseEnter={(e) => { if (showInstallCta || canLaunch || launchState !== LAUNCH_STATE.IDLE) e.currentTarget.style.filter = 'brightness(1.12)' }}
              onMouseLeave={(e) => { e.currentTarget.style.filter = 'none' }}
            >
              {playLabel}
            </button>
          )
          const updateButton = game.isUpdateAvailable ? (
            <button
              onClick={onOpenUpdate || onOpenWebsite}
              style={{ ...ACTION_BTN, minWidth: 130, background: 'var(--color-detail-accent)', color: 'var(--color-detail-accent-text)' }}
              onMouseEnter={(e) => { e.currentTarget.style.filter = 'brightness(1.12)' }}
              onMouseLeave={(e) => { e.currentTarget.style.filter = 'none' }}
              title={onOpenUpdate ? 'Choose a download mirror' : 'Open the game\u2019s page'}
            >
              <span style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
                <i className="fas fa-arrow-up" style={{ fontSize: 11 }}></i>UPDATE
              </span>
            </button>
          ) : null
          return (
            <>
              {/* The caret takes the colour of whatever it hangs from, so it is
                  green beside PLAY and accent beside INSTALL or UPDATE. playBg is
                  already green only when the button really is PLAY. */}
              {caretHost === 'primary' ? (
                <SplitButtonMenu
                  label={showLinuxLaunchOptions ? 'More play options' : 'More install options'}
                  items={installMenuItems}
                  caretBackground={playBg}
                  caretColor={playColor}
                >
                  {primaryButton}
                </SplitButtonMenu>
              ) : primaryButton}

              {updateButton && (caretHost === 'update' ? (
                <SplitButtonMenu
                  label="More install options"
                  items={installMenuItems}
                  caretBackground="var(--color-detail-accent)"
                  caretColor="var(--color-detail-accent-text)"
                >
                  {updateButton}
                </SplitButtonMenu>
              ) : updateButton)}
            </>
          )
        })()}

        {/* Version indicator */}
        {actionVersion && (
          <div style={{ display: 'flex', flexDirection: 'column', justifyContent: 'center', lineHeight: 1.25, marginLeft: 6, minWidth: 0 }}>
            {game.isUpdateAvailable && latestVersion && (
              <span style={{ fontSize: 12, fontWeight: 700, color: 'var(--color-detail-accent-text)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', display: 'flex', alignItems: 'center', gap: 5 }}>
                <i className="fas fa-arrow-up" style={{ fontSize: 9 }}></i>{latestVersion}
              </span>
            )}
            <span style={{ fontSize: 9, fontWeight: 700, letterSpacing: '0.08em', color: 'var(--color-muted)', textTransform: 'uppercase' }}>Selected Version</span>
            <span style={{ fontSize: 13, fontWeight: 600, color: actionVersion.isInstalled !== false ? 'var(--color-text)' : 'var(--color-danger)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
              {actionVersion.version || 'Unknown'}
              {actionVersion.isInstalled === false && <span style={{ fontSize: 10, color: 'var(--color-danger)', marginLeft: 6 }}>(missing)</span>}
            </span>
          </div>
        )}

        <div style={{ flex: 1 }} />

        <div className="flex min-w-0 flex-wrap items-center justify-end gap-0.5">
          {actions.filter(({ id }) => toolbarButtons.includes(id)).map(({
            id, label, icon, onSelect, disabled, title, style, pressed, hasDialog,
          }) => (
            <button
              key={id}
              type="button"
              onClick={onSelect}
              title={title || label}
              aria-label={label}
              aria-pressed={pressed}
              aria-haspopup={hasDialog ? 'dialog' : undefined}
              disabled={disabled}
              style={{ ...iconBtn(disabled), ...style }}
              className="shrink-0 gap-1.5 text-sm hover:bg-secondary hover:border-border"
            >
              {id === 'gog' ? <GogIcon size={16} /> : <i className={icon} aria-hidden="true"></i>}
              {id === 'wishlist' && <span className="whitespace-nowrap">{label}</span>}
            </button>
          ))}
          <button
            type="button"
            ref={moreButtonRef}
            onClick={() => setMenuOpen((open) => !open)}
            title="More game actions"
            aria-label="More game actions"
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            style={iconBtn(false)}
            className="shrink-0 hover:bg-secondary hover:border-border"
          >
            <i className="fas fa-ellipsis" aria-hidden="true"></i>
          </button>
        </div>

        {menuOpen && createPortal(
          <ContextMenu
            open
            anchor={moreButtonRef.current}
            items={menuItems}
            onClose={() => {
              setMenuOpen(false)
              moreButtonRef.current?.focus()
            }}
          />,
          document.body,
        )}
        {draftButtons && createPortal(
          <ConfirmModal
            open
            title="Customize toolbar"
            confirmLabel="Save"
            onConfirm={saveToolbarButtons}
            onCancel={closeCustomizer}
            body={(
              <div className="space-y-3">
                <p className="text-muted">Choose which actions appear on the toolbar for all games. Hidden actions are available under More game actions.</p>
                <div className="grid max-h-[45vh] gap-2 overflow-y-auto sm:grid-cols-2">
                  {Object.entries(TOOLBAR_BUTTONS).map(([id, { label }], index) => (
                    <label key={id} className="flex items-center gap-2">
                      <input
                        type="checkbox"
                        autoFocus={index === 0}
                        className="accent-accent"
                        checked={draftButtons.includes(id)}
                        onChange={(event) => {
                          const checked = event.currentTarget.checked
                          setDraftButtons((buttons) => checked ? [...buttons, id] : buttons.filter((buttonId) => buttonId !== id))
                        }}
                      />
                      {label}
                    </label>
                  ))}
                </div>
                <button type="button" className="rounded bg-button px-3 py-1.5 hover:bg-buttonHover" onClick={() => setDraftButtons(DEFAULT_TOOLBAR_BUTTONS)}>
                  Reset to defaults
                </button>
              </div>
            )}
          />,
          document.body,
        )}
      </div>
    </div>
  )
}
