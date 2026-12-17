const CLASSROOM_ORIGIN = 'https://classroom.google.com'

function isClassroomTab(url) {
  try {
    return new URL(url).origin === CLASSROOM_ORIGIN
  } catch {
    return false
  }
}

chrome.action.onClicked.addListener(async (tab) => {
  if (tab.id === undefined) return

  if (!isClassroomTab(tab.url)) {
    await chrome.sidePanel.setOptions({ tabId: tab.id, enabled: false })
    await chrome.action.setTitle({ tabId: tab.id, title: 'Open Google Classroom, then click this extension again.' })
    await chrome.action.setBadgeText({ tabId: tab.id, text: '!' })
    await chrome.action.setBadgeBackgroundColor({ tabId: tab.id, color: '#a02832' })
    return
  }

  // Invoke open during the click handler's user gesture. Awaiting any Chrome
  // API call before open can lose that gesture in Chromium browsers.
  const configured = chrome.sidePanel.setOptions({ tabId: tab.id, path: 'side-panel.html', enabled: true })
  const opened = chrome.sidePanel.open({ tabId: tab.id })
  await Promise.all([configured, opened])
  await chrome.action.setBadgeText({ tabId: tab.id, text: '' })
  await chrome.action.setTitle({ tabId: tab.id, title: 'Open Origin Java Submission Tester' })
})

// Close a tab's panel on a full navigation. The Instructor may reopen it
// explicitly on Classroom; no page URL or content is read during navigation.
chrome.tabs.onUpdated.addListener(async (tabId, changeInfo) => {
  if (changeInfo.status === 'loading') {
    await chrome.sidePanel.setOptions({ tabId, enabled: false })
  }
})
