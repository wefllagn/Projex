import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { runInNewContext } from 'node:vm'

const script = await readFile(new URL('./service-worker.js', import.meta.url), 'utf8')

function extensionHarness() {
  const calls = []
  const listeners = {}
  let gestureActive = false
  const chrome = {
    action: {
      onClicked: { addListener: (listener) => {
        listeners.clicked = (tab) => {
          gestureActive = true
          const result = listener(tab)
          gestureActive = false
          return result
        }
      } },
      setTitle: async (options) => { calls.push(['title', options]) },
      setBadgeText: async (options) => { calls.push(['badge', options]) },
      setBadgeBackgroundColor: async (options) => { calls.push(['badgeColor', options]) }
    },
    tabs: { onUpdated: { addListener: (listener) => { listeners.updated = listener } } },
    sidePanel: {
      setOptions: async (options) => { calls.push(['options', options]) },
      open: async (options) => {
        if (!gestureActive) throw new Error('sidePanel.open() may only be called in response to a user gesture.')
        calls.push(['open', options])
      }
    }
  }
  runInNewContext(script, { chrome, URL })
  return { calls, listeners }
}

test('explicit action on exact Classroom origin opens a tab-specific panel', async () => {
  const { calls, listeners } = extensionHarness()
  await listeners.clicked({ id: 7, url: 'https://classroom.google.com/c/test' })
  assert.equal(calls.some(([name, options]) => name === 'options' && options.tabId === 7 && options.path === 'side-panel.html' && options.enabled), true)
  assert.equal(calls.some(([name, options]) => name === 'open' && options.tabId === 7), true)
})

test('another origin, including a lookalike host, cannot open the panel', async () => {
  for (const url of ['https://classroom.google.com.evil.example/', 'http://classroom.google.com/', 'https://example.com/', undefined]) {
    const { calls, listeners } = extensionHarness()
    await listeners.clicked({ id: 7, url })
    assert.equal(calls.some(([name]) => name === 'open'), false)
    assert.equal(calls.some(([name, options]) => name === 'options' && options.enabled === false), true)
    assert.equal(calls.some(([name, options]) => name === 'badge' && options.text === '!'), true)
  }
})

test('full navigation disables an open tab panel without inspecting page content', async () => {
  const { calls, listeners } = extensionHarness()
  await listeners.updated(7, { status: 'loading' })
  assert.equal(calls.some(([name, options]) => name === 'options' && options.tabId === 7 && options.enabled === false), true)
})
