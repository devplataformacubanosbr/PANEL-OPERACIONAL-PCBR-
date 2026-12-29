async function reinjectDashboardBridge() {
  const files = chrome.runtime.getManifest().content_scripts?.[0]?.js;
  if (!files?.length) return;

  const tabs = await chrome.tabs.query({});
  await Promise.all(tabs.map(async (tab) => {
    if (!tab.id) return;
    if (tab.url && !/^https?:/i.test(tab.url)) return;
    try {
      await chrome.scripting.executeScript({
        target: { tabId: tab.id, allFrames: false },
        files,
      });
    } catch (err) {
      console.warn('Dashboard Auto-Fill: no se pudo reinyectar el puente en la pestaña', tab.id, err);
    }
  }));
}

async function reinjectWithRetry() {
  const delays = [0, 400, 1200, 2500, 4500];
  for (const delay of delays) {
    if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
    try {
      await reinjectDashboardBridge();
    } catch (err) {
      console.warn('Dashboard Auto-Fill: reintento de reinyección falló', err);
    }
  }
}

reinjectWithRetry();

chrome.runtime.onInstalled.addListener(() => {
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: false }).catch(() => {});
  reinjectWithRetry();
});

chrome.runtime.onStartup.addListener(() => {
  reinjectWithRetry();
});

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type === 'OPEN_SIDE_PANEL') {
    chrome.tabs.query({ active: true, currentWindow: true }).then(async (tabs) => {
      if (!tabs[0]?.id) {
        sendResponse({ ok: false });
        return;
      }
      await chrome.sidePanel.open({ tabId: tabs[0].id });
      sendResponse({ ok: true });
    }).catch((err) => sendResponse({ ok: false, error: err.message }));
    return true;
  }
  return false;
});
