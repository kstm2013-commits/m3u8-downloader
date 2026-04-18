const STORAGE_KEY = "capturedRequests";
const MAX_ITEMS = 500;
const DOWNLOADER_BASE_URL = "http://127.0.0.1:38491";
const DOWNLOADER_STATE_KEY = "downloaderState";
const RECENT_TASKS_KEY = "recentSyncedTasks";
const REQUEST_CONTEXT_BY_ID = new Map();

const HLS_CONTENT_TYPES = [
  "application/vnd.apple.mpegurl",
  "application/x-mpegurl",
  "audio/mpegurl",
  "audio/x-mpegurl"
];

const TRACKED_REQUEST_TYPES = new Set(["media", "xmlhttprequest", "fetch", "other"]);
const MEDIA_KEYWORDS = ["m3u8", "playlist", "manifest", "mpegurl", "hls", "mpd", "/key", ".ts", ".m4s"];
const MEDIA_EXTENSION_PATTERN = /\.(m3u8|mpd|m4s|ts|mp4|mp3|aac|key)(?:$|[?#])/i;

function isM3u8Url(url) {
  return /\.m3u8(?:$|[?#])/i.test(url);
}

function hasM3u8Keyword(url) {
  return /m3u8/i.test(url);
}

function hasMediaKeyword(url) {
  return MEDIA_KEYWORDS.some((keyword) => url.toLowerCase().includes(keyword));
}

function hasMediaExtension(url) {
  return MEDIA_EXTENSION_PATTERN.test(url);
}

function getHeaderValue(headers, name) {
  const header = headers?.find((item) => item.name?.toLowerCase() === name.toLowerCase());
  return header?.value || "";
}

function isHlsContentType(contentType) {
  const normalized = contentType.toLowerCase();
  return HLS_CONTENT_TYPES.some((value) => normalized.includes(value));
}

function getMatchReasons(details) {
  const reasons = [];
  const contentType = details.contentType || getHeaderValue(details.responseHeaders, "content-type");
  const requestType = details.type || "other";

  if (details.url && isM3u8Url(details.url)) {
    reasons.push("url-suffix");
  }

  if (details.url && hasM3u8Keyword(details.url) && !reasons.includes("url-suffix")) {
    reasons.push("url-keyword");
  }

  if (contentType && isHlsContentType(contentType)) {
    reasons.push("content-type");
  }

  if (details.url && hasMediaExtension(details.url)) {
    reasons.push("media-extension");
  }

  if (details.url && hasMediaKeyword(details.url) && !reasons.includes("url-keyword")) {
    reasons.push("media-keyword");
  }

  if (TRACKED_REQUEST_TYPES.has(requestType)) {
    reasons.push(`request-type:${requestType}`);
  }

  return {
    reasons,
    contentType,
    requestType
  };
}

async function getCapturedRequests() {
  const result = await chrome.storage.local.get(STORAGE_KEY);
  return Array.isArray(result[STORAGE_KEY]) ? result[STORAGE_KEY] : [];
}

async function setCapturedRequests(items) {
  await chrome.storage.local.set({ [STORAGE_KEY]: items });
}

async function getDownloaderState() {
  const result = await chrome.storage.local.get(DOWNLOADER_STATE_KEY);
  return result[DOWNLOADER_STATE_KEY] || { online: false, checkedAt: null, message: "未检查" };
}

async function setDownloaderState(state) {
  await chrome.storage.local.set({ [DOWNLOADER_STATE_KEY]: state });
}

async function getRecentSyncedTasks() {
  const result = await chrome.storage.local.get(RECENT_TASKS_KEY);
  return Array.isArray(result[RECENT_TASKS_KEY]) ? result[RECENT_TASKS_KEY] : [];
}

async function setRecentSyncedTasks(items) {
  await chrome.storage.local.set({ [RECENT_TASKS_KEY]: items.slice(0, 5) });
}

function getRequestContext(details) {
  return REQUEST_CONTEXT_BY_ID.get(details.requestId) || {};
}

async function rememberRequestHeaders(details) {
  const requestHeaders = details.requestHeaders || [];
  REQUEST_CONTEXT_BY_ID.set(details.requestId, {
    requestHeaders: {
      Referer: getHeaderValue(requestHeaders, "referer"),
      Origin: getHeaderValue(requestHeaders, "origin"),
      "User-Agent": getHeaderValue(requestHeaders, "user-agent"),
      Cookie: getHeaderValue(requestHeaders, "cookie"),
      Authorization: getHeaderValue(requestHeaders, "authorization")
    },
    tabId: details.tabId,
    initiator: details.initiator || ""
  });
}

async function removeRequestContext(requestId) {
  REQUEST_CONTEXT_BY_ID.delete(requestId);
}

async function getTabTitle(tabId) {
  if (typeof tabId !== "number" || tabId < 0) {
    return "";
  }

  try {
    const tab = await chrome.tabs.get(tabId);
    return tab?.title || "";
  } catch {
    return "";
  }
}

async function checkDownloaderHealth() {
  try {
    const response = await fetch(`${DOWNLOADER_BASE_URL}/api/status`);
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }

    const status = await response.json();
    await setDownloaderState({
      online: true,
      checkedAt: new Date().toISOString(),
      message: `在线 · 运行中 ${status.activeTasks} 个任务`
    });
    return true;
  } catch (error) {
    await setDownloaderState({
      online: false,
      checkedAt: new Date().toISOString(),
      message: error.message
    });
    return false;
  }
}

function shouldAutoSync(details, reasons) {
  if (!details.url) {
    return false;
  }

  return isM3u8Url(details.url) || hasM3u8Keyword(details.url) || reasons.includes("content-type");
}

async function syncRequestToDownloader(request) {
  const downloaderOnline = await checkDownloaderHealth();
  if (!downloaderOnline) {
    throw new Error("下载器未启动");
  }

  const response = await fetch(`${DOWNLOADER_BASE_URL}/api/tasks/auto-import`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      url: request.url,
      sourcePageUrl: request.initiator,
      sourceTitle: request.sourceTitle,
      fileName: "",
      headers: request.headers
    })
  });

  if (!response.ok) {
    throw new Error(`Downloader sync failed: ${response.status}`);
  }

  return response.json();
}

async function appendCapturedRequest(details) {
  const { reasons, contentType, requestType } = getMatchReasons(details);
  if (!details.url || (!TRACKED_REQUEST_TYPES.has(requestType) && reasons.length === 0)) {
    return;
  }

  const capturedRequests = await getCapturedRequests();
  const context = getRequestContext(details);
  const sourceTitle = await getTabTitle(details.tabId);
  const request = {
    id: `${details.tabId}:${details.requestId}:${details.timeStamp}`,
    url: details.url,
    method: details.method,
    type: requestType,
    initiator: details.initiator || "",
    tabId: details.tabId,
    timeStamp: details.timeStamp,
    firstSeenAt: new Date(details.timeStamp).toISOString(),
    statusCode: details.statusCode || null,
    contentType,
    matchReasons: reasons,
    fromCache: details.fromCache || false,
    syncStatus: "idle",
    syncMessage: "",
    sourceTitle,
    headers: context.requestHeaders || {}
  };

  const duplicateIndex = capturedRequests.findIndex((item) => item.url === request.url);
  if (duplicateIndex >= 0) {
    const existingReasons = Array.isArray(capturedRequests[duplicateIndex].matchReasons)
      ? capturedRequests[duplicateIndex].matchReasons
      : [];
    capturedRequests[duplicateIndex] = {
      ...capturedRequests[duplicateIndex],
      ...request,
      matchReasons: [...new Set([...existingReasons, ...request.matchReasons])],
      contentType: request.contentType || capturedRequests[duplicateIndex].contentType || "",
      statusCode: request.statusCode || capturedRequests[duplicateIndex].statusCode || null
    };
  } else {
    capturedRequests.unshift(request);
  }

  if (capturedRequests.length > MAX_ITEMS) {
    capturedRequests.length = MAX_ITEMS;
  }

  await setCapturedRequests(capturedRequests);

  if (shouldAutoSync(details, reasons)) {
    try {
      const result = await syncRequestToDownloader(request);
      const syncedItems = await getCapturedRequests();
      const targetItem = syncedItems.find((item) => item.url === request.url);
      if (targetItem) {
        targetItem.syncStatus = result.duplicate ? "duplicate" : "synced";
        targetItem.syncMessage = result.duplicate ? "任务已存在" : `已同步: ${result.task.id}`;
        await setCapturedRequests(syncedItems);
      }

      if (result.task) {
        const recentTasks = await getRecentSyncedTasks();
        recentTasks.unshift({
          id: result.task.id,
          fileName: result.task.fileName,
          status: result.task.status,
          createdAt: new Date().toISOString()
        });
        await setRecentSyncedTasks(recentTasks);
      }
    } catch (error) {
      const syncedItems = await getCapturedRequests();
      const targetItem = syncedItems.find((item) => item.url === request.url);
      if (targetItem) {
        targetItem.syncStatus = "error";
        targetItem.syncMessage = error.message;
        await setCapturedRequests(syncedItems);
      }
    }
  }
}

chrome.runtime.onInstalled.addListener(() => {
  chrome.storage.local.set({ [STORAGE_KEY]: [] });
});

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type === "getCapturedRequests") {
    getCapturedRequests().then((items) => sendResponse({ items }));
    return true;
  }

  if (message?.type === "getDownloaderMeta") {
    Promise.all([getDownloaderState(), getRecentSyncedTasks()]).then(([downloaderState, recentTasks]) => {
      sendResponse({ downloaderState, recentTasks });
    });
    return true;
  }

  if (message?.type === "clearCapturedRequests") {
    setCapturedRequests([]).then(() => sendResponse({ ok: true }));
    return true;
  }

  return false;
});

chrome.webRequest.onBeforeRequest.addListener(
  (details) => {
    appendCapturedRequest(details).catch((error) => {
      console.error("Failed to store m3u8 request", error);
    });
  },
  { urls: ["<all_urls>"] }
);

chrome.webRequest.onBeforeSendHeaders.addListener(
  (details) => {
    rememberRequestHeaders(details).catch((error) => {
      console.error("Failed to capture request headers", error);
    });
  },
  { urls: ["<all_urls>"] },
  ["requestHeaders", "extraHeaders"]
);

chrome.webRequest.onHeadersReceived.addListener(
  (details) => {
    appendCapturedRequest(details).catch((error) => {
      console.error("Failed to store m3u8 response", error);
    });
  },
  { urls: ["<all_urls>"] },
  ["responseHeaders"]
);

chrome.webRequest.onCompleted.addListener(
  (details) => {
    removeRequestContext(details.requestId).catch(() => {});
  },
  { urls: ["<all_urls>"] }
);

chrome.webRequest.onErrorOccurred.addListener(
  (details) => {
    removeRequestContext(details.requestId).catch(() => {});
  },
  { urls: ["<all_urls>"] }
);

checkDownloaderHealth().catch(() => {});