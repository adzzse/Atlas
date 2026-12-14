'use strict'

// Chromium can deliver side buttons over web content without emitting an
// app-command. Forward both routes so the receiving window owns navigation,
// including the separate Properties window when its image viewer is open.
module.exports = function registerMouseNavigation(win) {
  win.webContents.on('before-mouse-event', (event, mouse) => {
    if (mouse.button !== 'back' && mouse.button !== 'forward') return
    event.preventDefault()
    if (mouse.type === 'mouseUp') win.webContents.send('navigate-history', mouse.button)
  })
  win.on('app-command', (event, command) => {
    if (command === 'browser-backward') win.webContents.send('navigate-history', 'back')
    else if (command === 'browser-forward') win.webContents.send('navigate-history', 'forward')
  })
}
