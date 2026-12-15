// background.js — MV3 service worker. Thin wiring only: the device-flow
// logic lives in lib/deviceFlowRunner.js (storage-backed and alarm-driven,
// because Chrome kills an idle service worker after ~30s) and is tested
// there. Listeners MUST be registered synchronously at top level.
import { requestDeviceCode, checkTokenOnce } from "./lib/deviceFlow.js";
import { createDeviceFlowRunner, ALARM_NAME } from "./lib/deviceFlowRunner.js";
import { chromeStorageAdapter } from "./lib/storageAdapter.js";
import { saveConnection } from "./lib/connection.js";
import { getToken } from "./lib/tokenVault.js";
import { ghGraphQL, getRecentlyPushedRepos } from "./lib/github.js";
import { syncProgressionFromPulse } from "./lib/progression/sync.js";
import { createEnrichRunner } from "./lib/enrichRunner.js";
import { createBaselineRunner, createBaselineMessageHandler } from "./lib/baselineRunner.js";
import { createRefreshRunner, createRefreshMessageHandler, armRefreshAlarm, REFRESH_ALARM } from "./lib/refreshRunner.js";

// The ONE refresh path (Plan Phase 2): the alarm, startup, a fresh connection and
// the popup all call this. The popup never fetches by itself.
const refresh = createRefreshRunner({
  adapter: chromeStorageAdapter,
  getToken,
  ghGraphQL,
  getRecentlyPushedRepos,
  syncProgression: syncProgressionFromPulse,
  enrich: createEnrichRunner({ adapter: chromeStorageAdapter, ghGraphQL }), // Phase 6: opt-in, +1 GraphQL per real refresh
});
const handleRefreshMessage = createRefreshMessageHandler(refresh);

// Phase 7: the one-time, user-started history baseline. Resumable, so every wake-up that could
// follow a killed worker or a rate-limit pause simply calls resume() (a no-op when nothing is unfinished).
const baseline = createBaselineRunner({ adapter: chromeStorageAdapter, getToken, ghGraphQL });
const handleBaselineMessage = createBaselineMessageHandler(baseline);

const logFailure = (e) => console.error("GITSTREAK background:", e);

const runner = createDeviceFlowRunner({
  storage: chrome.storage.local,
  alarms: chrome.alarms,
  requestDeviceCode,
  checkTokenOnce,
  onSuccess: async (token, { scopes }) => {
    await saveConnection(chromeStorageAdapter, token, { scopes });
    refresh.run({ reason: "connected" }).catch(logFailure); // fill Pulse even if the popup was closed
  },
  broadcast: (message) => {
    chrome.runtime.sendMessage(message).catch(() => {}); // no popup open is normal
  },
});


chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id) return false; // only our own extension pages

  const pending = handleRefreshMessage(msg) ?? handleBaselineMessage(msg);
  if (pending) {
    pending.then(sendResponse).catch((e) => {
      logFailure(e);
      sendResponse({ status: "error", message: "Couldn't refresh — try again." });
    });
    return true; // async response
  }

  switch (msg?.type) {
    case "gitstreak:start-device-flow":
      runner.startFlow({ includePrivate: msg.includePrivate === true }).catch(logFailure);
      return false;
    case "gitstreak:cancel-device-flow":
      runner.cancelFlow().catch(logFailure);
      return false;
    case "gitstreak:poll-device-flow-now":
      runner.pollOnce().catch(logFailure);
      return false;
    case "gitstreak:query-device-flow-status":
      runner.queryStatus().then(sendResponse).catch((e) => {
        logFailure(e);
        sendResponse(null);
      });
      return true; // async response
    case "gitstreak:ack-device-flow-status":
      runner.ackStatus().catch(logFailure);
      return false;
    default:
      return false;
  }
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === ALARM_NAME) runner.pollOnce().catch(logFailure);
  else if (alarm.name === REFRESH_ALARM) {
    refresh.run({ reason: "alarm" }).catch(logFailure);
    baseline.resume().catch(logFailure); // continues a paused or interrupted baseline
  }
});

const arm = () => armRefreshAlarm(chrome.alarms).catch(logFailure);
chrome.runtime.onStartup.addListener(() => {
  runner.resume().catch(logFailure);
  arm();
  refresh.run({ reason: "startup" }).catch(logFailure); // honours the TTL: a no-op if data is recent
  baseline.resume().catch(logFailure);
});
chrome.runtime.onInstalled.addListener(() => {
  runner.resume().catch(logFailure);
  arm();
});
arm(); // every worker start: the alarm may have been lost (idempotent)
