/**
 * Chrome Extension Manifest V3 Background Service Worker。
 * 負責管理單例全頁工作台分頁（app.html）的開啟與聚焦。
 */

interface OpenWorkbenchMessage {
  type: 'OPEN_WORKBENCH';
  yearRoc?: number;
}

async function openOrFocusWorkbench(yearRoc?: number): Promise<void> {
  const baseUrl = chrome.runtime.getURL('app.html');
  const targetUrl = yearRoc ? `${baseUrl}?year=${encodeURIComponent(String(yearRoc))}` : baseUrl;

  const existingTabs = await chrome.tabs.query({ url: `${baseUrl}*` });
  if (existingTabs.length > 0 && existingTabs[0].id !== undefined) {
    const tab = existingTabs[0];
    if (yearRoc && tab.id !== undefined) {
      await chrome.tabs.update(tab.id, { url: targetUrl, active: true });
    } else if (tab.id !== undefined) {
      await chrome.tabs.update(tab.id, { active: true });
    }
    if (tab.windowId !== undefined) {
      await chrome.windows.update(tab.windowId, { focused: true });
    }
    return;
  }

  await chrome.tabs.create({ url: targetUrl });
}

chrome.action.onClicked.addListener(() => {
  void openOrFocusWorkbench();
});

chrome.runtime.onMessage.addListener((message: OpenWorkbenchMessage, _sender, sendResponse) => {
  if (message?.type === 'OPEN_WORKBENCH') {
    void openOrFocusWorkbench(message.yearRoc).then(() => sendResponse({ ok: true }));
    return true;
  }
  return false;
});
