import test from 'node:test'
import assert from 'node:assert/strict'
import { initializeTheme, resolvedTheme, THEME_KEY } from './theme.js'

function harness(initial = {}) {
  const state = { ...initial }
  const writes = []
  const root = { dataset: {} }
  const attributes = {}
  const listeners = {}
  const button = { disabled: false, textContent: '', title: '',
    setAttribute(name, value) { attributes[name] = value },
    addEventListener(name, listener) { listeners[name] = listener } }
  const storage = { get: async key => ({ [key]: state[key] }),
    set: async value => { writes.push(value); Object.assign(state, value) } }
  return { root, button, attributes, listeners, state, writes, storage }
}

test('initial theme follows system preference only when no valid saved choice exists', async () => {
  assert.equal(resolvedTheme(undefined, false), 'light')
  assert.equal(resolvedTheme(undefined, true), 'dark')
  assert.equal(resolvedTheme('light', true), 'light')
  assert.equal(resolvedTheme('dark', false), 'dark')
  assert.equal(resolvedTheme('unexpected', true), 'dark')
  const ui = harness()
  await initializeTheme({ root: ui.root, button: ui.button, storage: ui.storage, systemDark: true })
  assert.equal(ui.root.dataset.theme, 'dark')
  assert.equal(ui.button.textContent, 'Light')
  assert.equal(ui.attributes['aria-label'], 'Switch to light mode')
  assert.equal(ui.attributes['aria-pressed'], 'true')
  assert.deepEqual(ui.writes, [])
})

test('Light and Dark toggle persists only the theme and leaves tester and form state intact', async () => {
  const credential = { origin: 'http://127.0.0.1:4317', token: 'private-test-value' }
  const activeGuiSession = { id: 'session-test-value' }
  const ui = harness({ [THEME_KEY]: 'light', localTesterConnection: credential, activeGuiSession })
  const configuration = { selectedFile: 'Main.java', mainClass: 'Main', stdin: '8\n', runMode: 'console', result: 'Success' }
  const original = { ...configuration }
  await initializeTheme({ root: ui.root, button: ui.button, storage: ui.storage, systemDark: true })
  assert.equal(ui.root.dataset.theme, 'light')
  assert.equal(ui.attributes['aria-label'], 'Switch to dark mode')
  assert.equal(ui.attributes['aria-pressed'], 'false')
  await ui.listeners.click()
  assert.equal(ui.root.dataset.theme, 'dark')
  assert.equal(ui.attributes['aria-label'], 'Switch to light mode')
  assert.equal(ui.attributes['aria-pressed'], 'true')
  await ui.listeners.click()
  assert.equal(ui.root.dataset.theme, 'light')
  assert.equal(ui.attributes['aria-label'], 'Switch to dark mode')
  assert.equal(ui.attributes['aria-pressed'], 'false')
  assert.deepEqual(ui.writes, [{ [THEME_KEY]: 'dark' }, { [THEME_KEY]: 'light' }])
  assert.equal(ui.state.localTesterConnection, credential)
  assert.equal(ui.state.activeGuiSession, activeGuiSession)
  assert.deepEqual(configuration, original)
})

test('saved Dark preference is restored independently of current system theme', async () => {
  const ui = harness({ [THEME_KEY]: 'dark' })
  await initializeTheme({ root: ui.root, button: ui.button, storage: ui.storage, systemDark: false })
  assert.equal(ui.root.dataset.theme, 'dark')
  assert.equal(ui.button.disabled, false)
  assert.equal(ui.button.title, 'Switch to light mode')
})
