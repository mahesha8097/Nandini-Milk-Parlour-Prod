import { useEffect, useRef } from 'react';

const overlayStack = [];
let nextBackId = 1;
let listenerAttached = false;
let historyOpChain = Promise.resolve();
let pendingProgrammaticPop = null;
let lastConsumedOverlayAt = 0;

function handleGlobalPopState(event) {
  if (pendingProgrammaticPop) {
    const { resolve, timer } = pendingProgrammaticPop;
    pendingProgrammaticPop = null;
    lastConsumedOverlayAt = Date.now();
    clearTimeout(timer);
    resolve();
    return;
  }

  // If an overlay/sub-screen is registered on our LIFO stack, consume the Back action
  if (overlayStack.length > 0) {
    const topEntry = overlayStack.pop();
    topEntry.poppedByUser = true;
    topEntry.pushed = false;
    lastConsumedOverlayAt = Date.now();
    try {
      topEntry.onBackRef.current?.(event);
    } catch (err) {
      console.error('Back handler callback failed:', err);
    }
  }
}

function ensurePopStateListener() {
  if (typeof window === 'undefined' || listenerAttached) return;
  window.addEventListener('popstate', handleGlobalPopState);
  listenerAttached = true;
}

if (typeof window !== 'undefined') {
  ensurePopStateListener();
}

function enqueueHistoryOp(fn) {
  historyOpChain = historyOpChain.then(() => fn()).catch(() => {});
  return historyOpChain;
}

function performProgrammaticBackIfTop(entryId) {
  if (typeof window === 'undefined') return Promise.resolve();
  if (window.history.state?.__nandiniBackId !== entryId) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      if (pendingProgrammaticPop?.resolve === resolve) {
        pendingProgrammaticPop = null;
      }
      resolve();
    }, 90);
    pendingProgrammaticPop = { resolve, timer };
    window.history.back();
  });
}

/**
 * Returns true if the current popstate tick was already consumed by an in-app
 * modal, sub-screen, or drawer so outer tab listeners leave the current tab intact.
 */
export function wasBackConsumedByOverlay() {
  return Date.now() - lastConsumedOverlayAt < 120;
}

/**
 * Pushes a tab history entry through the serialized history queue so it never
 * races against closing overlays.
 */
export function pushTabHistoryState(tabId, params = {}) {
  if (typeof window === 'undefined') return;
  ensurePopStateListener();
  enqueueHistoryOp(() => {
    const targetHash = `#${tabId}`;
    if (window.location.hash !== targetHash || window.history.state?.__nandiniTab !== tabId) {
      window.history.pushState({ __nandiniTab: tabId, navParams: params }, '', targetHash);
    }
  });
}

/**
 * Tags the current entry with tab metadata without creating an extra entry.
 */
export function replaceTabHistoryState(tabId, params = {}, isRoot = false) {
  if (typeof window === 'undefined') return;
  ensurePopStateListener();
  enqueueHistoryOp(() => {
    const targetHash = `#${tabId}`;
    window.history.replaceState(
      { ...(window.history.state || {}), __nandiniTab: tabId, navParams: params, ...(isRoot ? { __nandiniRoot: true } : {}) },
      '',
      targetHash
    );
  });
}

/**
 * Registers an in-app backable layer (modal, stop screen, zone folder, drawer)
 * so Android/iOS/browser Back or edge swipe-back closes it before navigating away.
 */
export function useBackHandler(isActive, onBack) {
  const onBackRef = useRef(onBack);
  onBackRef.current = onBack;

  useEffect(() => {
    if (!isActive || typeof window === 'undefined') return;
    ensurePopStateListener();

    const id = `bk_${nextBackId++}`;
    const entry = {
      id,
      onBackRef,
      active: true,
      pushed: false,
      poppedByUser: false
    };

    overlayStack.push(entry);

    enqueueHistoryOp(() => {
      if (!entry.active || entry.poppedByUser) return;
      const baseState = window.history.state || {};
      window.history.pushState({ ...baseState, __nandiniBackId: id }, '', window.location.href);
      entry.pushed = true;
    });

    return () => {
      entry.active = false;
      const idx = overlayStack.indexOf(entry);
      if (idx !== -1) {
        overlayStack.splice(idx, 1);
      }
      if (!entry.poppedByUser) {
        enqueueHistoryOp(() => {
          if (!entry.pushed || entry.poppedByUser) return;
          return performProgrammaticBackIfTop(id);
        });
      }
    };
  }, [isActive]);
}
