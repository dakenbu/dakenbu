// The general seat belongs to the current invitation in this tab. The
// organizer's seats use separate per-tournament keys.
export const playerSeatKey = "dakenbu_tournament_seat";

export function hasInvitationFragment() {
  // An explicit empty '#' has an empty location.hash, just like a reload.
  return location.href.includes("#");
}

// Only null (no invitation) permits a seat return. A malformed invitation
// still starts a new reception. Clear the old proof before stripping the
// fragment so even a reload during lazy loading cannot resume another game.
function consumeFragment() {
  const supplied = hasInvitationFragment();
  const invite = location.hash.slice(1);
  if (supplied) {
    try { sessionStorage.removeItem(playerSeatKey); } catch { /* Storage may be blocked. */ }
  }
  if (supplied || location.search) history.replaceState(null, "", location.pathname);
  if (!supplied) return null;
  return /^[a-zA-Z0-9_.-]{1,512}$/.test(invite) ? invite : "";
}

let initial: string | null = null;
function clear() {
  initial = null;
  window.removeEventListener("popstate", clear);
  window.removeEventListener("pagehide", clear);
}

export function captureInvitation() {
  if (!/^\/tournaments\/join\/?$/.test(location.pathname)) return;
  initial = consumeFragment();
  if (initial !== null) {
    window.addEventListener("popstate", clear);
    window.addEventListener("pagehide", clear);
  }
}

export function takeInvitation() {
  const invite = hasInvitationFragment() ? consumeFragment() : initial;
  clear();
  return invite;
}
