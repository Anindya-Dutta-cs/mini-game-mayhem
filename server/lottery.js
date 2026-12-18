// Lottery session for one lobby.
//
// Each player gets one spin by default. In small lobbies (4 players or fewer)
// everyone spins twice, interleaved round-robin so it stays fair and fun.
export class LotterySession {
  constructor(playerIds, spinsPerPlayer) {
    this.spins = [];
    for (let s = 0; s < spinsPerPlayer; s++) {
      for (const id of playerIds) this.spins.push({ id, done: false });
    }
  }

  get total() {
    return this.spins.length;
  }

  get doneCount() {
    return this.spins.reduce((n, s) => n + (s.done ? 1 : 0), 0);
  }

  // First spin that has not been taken yet, or null when the lottery is over.
  current() {
    return this.spins.find((s) => !s.done) || null;
  }

  // The socket that is allowed to spin calls this (validated by the caller).
  markDone(id) {
    const spin = this.spins.find((s) => !s.done && s.id === id);
    if (spin) spin.done = true;
  }

  // Drop every pending spin of a player who left mid-lottery.
  removePlayer(id) {
    this.spins = this.spins.filter((s) => s.id !== id);
  }
}
