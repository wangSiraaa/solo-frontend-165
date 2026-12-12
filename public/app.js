// Lazy desk entry. Loaded on first interaction only.
// Revisit behaviour: served with `immutable` caching, so this chunk — and its
// imports — transfer zero bytes on the second and later visits.
import { initDesk } from './desk.js';

let current = null;

async function mount() {
  if (current) return current;
  current = await initDesk({
    pendingChannel: window.__PENDING_CHANNEL__ || null,
    pendingView: window.__PENDING_VIEW__ || null,
  });
  window.__DESK_READY__ = true;
  window.dispatchEvent(new CustomEvent('desk:ready'));
  return current;
}

// Explicit unmount + remount so the leak benchmark can cycle the desk open and
// closed repeatedly and observe whether the heap is actually reclaimed.
window.__MOUNT_DESK__ = mount;
window.__UNMOUNT_DESK__ = () => {
  if (current) { current.dispose?.(); current = null; }
};

window.__DESK__ = await mount();
