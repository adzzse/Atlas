const { contextBridge } = require('electron')

// Forum scripts use feature detection in their own world before writing badges.
contextBridge.executeInMainWorld({
  func: () => {
    const prototype = Object.getPrototypeOf(navigator)
    Reflect.deleteProperty(prototype, 'setAppBadge')
    Reflect.deleteProperty(prototype, 'clearAppBadge')
  },
})
