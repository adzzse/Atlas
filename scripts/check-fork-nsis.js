'use strict'

const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const { registeredNsisDirectory } = require('../electron/update/windowsNsis')

// This changes the real Windows installer registration. Use only the disposable
// release runner, where no existing Atlas installation should be registered.
assert.equal(process.platform, 'win32')
assert.equal(process.env.GITHUB_ACTIONS, 'true')
assert.equal(process.env.RUNNER_ENVIRONMENT, 'github-hosted')
assert.match(process.env.FORK_BUILD_NUMBER || '', /^\d+$/)
assert.match(process.env.FORK_VERSION || '', /^\d+\.\d+\.\d+-fork\.\d+$/)

const setup = path.resolve('release', 'fork-' + process.env.FORK_BUILD_NUMBER, 'Atlas-Setup ' + process.env.FORK_VERSION + '.exe')
const elevate = path.join(path.dirname(setup), 'win-unpacked', 'resources', 'elevate.exe')
const root = fs.mkdtempSync(path.join(process.env.RUNNER_TEMP, 'atlas-nsis-'))
const installed = path.join(root, 'Registered Client')
const other = path.join(root, 'Atlas Portable')
const marker = path.join(other, 'portable.txt')
const otherFile = path.join(other, 'untouched.txt')
const app = path.join(installed, 'Atlas.exe')
const archive = path.join(installed, 'resources', 'app.asar')

function runSetup(args, expectedCode, launchOptions = {}) {
  const result = spawnSync(setup, ['/S', ...args], { windowsHide: true, timeout: 180_000, ...launchOptions })
  if (result.error) throw result.error
  assert.equal(result.status, expectedCode, 'Setup arguments: ' + args.join(' '))
}

// NSIS expects the raw unquoted /D form on a fresh install. Update calls
// below use Node's standard argument quoting, matching electron-updater.
runSetup(['/D=' + installed], 0, { argv0: '"' + setup + '"', windowsVerbatimArguments: true })
assert.equal(registeredNsisDirectory(app), installed)

fs.mkdirSync(other)
fs.writeFileSync(marker, '')
fs.writeFileSync(otherFile, 'other installation')
for (const folder of ['data', 'launchers']) {
  fs.writeFileSync(path.join(installed, folder, 'keep.txt'), folder)
}
const originalSize = fs.statSync(archive).size
const oldApp = 'old application files'
fs.writeFileSync(archive, oldApp)

// A different or omitted destination cannot uninstall the registered copy.
runSetup(['--updated', '/D=' + other], 2)
runSetup(['--updated'], 2)
assert.equal(fs.readFileSync(archive, 'utf8'), oldApp)
assert.equal(registeredNsisDirectory(app), installed)

// The same explicit destination replaces the runtime and preserves user files.
runSetup(['--updated', '/D=' + installed], 0)
assert.equal(fs.statSync(archive).size, originalSize)

// A normal Windows client needs the elevation helper. Its old Elevate build
// reconstructs the command line and appends a space after the last argument.
// It does not propagate Setup's exit code, so verify the actual replacement.
fs.writeFileSync(archive, oldApp)
const elevated = spawnSync(elevate, ['-wait', setup, '/S', '--updated', '/D=' + installed], {
  windowsHide: true, timeout: 180_000,
})
if (elevated.error) throw elevated.error
assert.equal(elevated.status, 0, 'The elevation helper must launch Setup.')
assert.equal(fs.statSync(archive).size, originalSize, 'Elevated Setup must apply the update.')
assert.equal(registeredNsisDirectory(app), installed)
for (const folder of ['data', 'launchers']) {
  assert.equal(fs.readFileSync(path.join(installed, folder, 'keep.txt'), 'utf8'), folder)
}
assert.equal(fs.readFileSync(otherFile, 'utf8'), 'other installation')
assert.ok(fs.existsSync(marker))
assert.ok(!fs.existsSync(path.join(other, 'Atlas.exe')))
console.log('Verified same-directory NSIS update, preserved user files, and rejection of unsafe destinations.')
