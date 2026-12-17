export const THEME_KEY = 'originPanelTheme'

export function resolvedTheme(saved, systemDark) {
  return saved === 'light' || saved === 'dark' ? saved : systemDark ? 'dark' : 'light'
}

export async function initializeTheme({ root, button, storage = chrome.storage.local,
  systemDark = matchMedia('(prefers-color-scheme: dark)').matches }) {
  button.disabled = true
  let saved
  try { saved = (await storage.get(THEME_KEY))[THEME_KEY] } catch { saved = undefined }
  let theme = resolvedTheme(saved, systemDark)
  const apply = () => {
    const dark = theme === 'dark'
    root.dataset.theme = theme
    button.textContent = dark ? 'Light' : 'Dark'
    button.setAttribute('aria-label', dark ? 'Switch to light mode' : 'Switch to dark mode')
    button.setAttribute('aria-pressed', String(dark))
    button.title = dark ? 'Switch to light mode' : 'Switch to dark mode'
  }
  apply()
  button.disabled = false
  button.addEventListener('click', async () => {
    button.disabled = true
    theme = theme === 'dark' ? 'light' : 'dark'
    apply()
    try { await storage.set({ [THEME_KEY]: theme }) } catch { /* Keep the selected appearance for this panel. */ }
    finally { button.disabled = false }
  })
}
