// test/helpers/fakeWorker.mjs
// Plays the MV3 service worker for popup tests: the REAL refresh runner (real
// vault, real progression sync, the test's mocked GitHub via globalThis.fetch)
// answering the popup's chrome.runtime.sendMessage in the same fake world.
import { createRefreshRunner, createRefreshMessageHandler } from "../../lib/refreshRunner.js";
import { ghGraphQL, getRecentlyPushedRepos } from "../../lib/github.js";
import { getToken } from "../../lib/tokenVault.js";
import { chromeStorageAdapter } from "../../lib/storageAdapter.js";
import { syncProgressionFromPulse } from "../../lib/progression/sync.js";

/** @param world a fakeDom `setup()` world. Returns the runner for direct use. */
export function attachWorker(world, overrides = {}) {
  const runner = createRefreshRunner({
    adapter: chromeStorageAdapter,
    getToken,
    ghGraphQL,
    getRecentlyPushedRepos,
    syncProgression: syncProgressionFromPulse,
    ...overrides,
  });
  const handle = createRefreshMessageHandler(runner);
  world.setResponder((msg) => handle(msg) ?? undefined);
  return runner;
}
