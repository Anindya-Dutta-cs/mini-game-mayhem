// Tiny shared helpers used by several modules.

// Keep in sync with server/lobby.js PLAYER_COLORS.
export const PALETTE = ['#ff6b6b', '#ffa94d', '#ffd43b', '#51cf66', '#38d9a9', '#4dabf7', '#9775fa', '#f783ac'];

export function escapeHtml(text) {
  return String(text).replace(/[&<>"']/g, (ch) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]
  ));
}

export function stateLabel(state) {
  return { lobby: 'In Lobby', lottery: 'Picking Games', 'in-game': 'In Game' }[state] || state;
}
