// =============================================================================
// RaceLobbyManager - maps lobbies to their authoritative races and enforces
// the isolation guarantees of the racing mode:
//
//   - one race per lobby at a time (a stale race is released on replace)
//   - every race is capped at 8 participants (hard cap, like the lobby)
//   - a race only ever touches the participants handed to it, and every
//     broadcast goes exclusively to that lobby's socket room
//
// Instantiated once per server process (shared with the GrandPrix game).
// =============================================================================
import { RacingServer } from './RacingServer.js';
import { carCap } from './RaceValidation.js';

export class RaceLobbyManager {
  constructor() {
    this.races = new Map(); // lobbyId -> RacingServer
  }

  /**
   * Create (or replace) the race for a lobby.
   * @param {object} opts { lobbyId, io, players, trackId, duration }
   */
  createRace(opts) {
    if (!opts || !opts.lobbyId) return null;
    const players = (opts.players || []).slice(0, carCap());
    if (players.length === 0) return null;
    this.release(opts.lobbyId); // never two live races for one lobby
    const race = new RacingServer({ ...opts, players });
    this.races.set(opts.lobbyId, race);
    return race;
  }

  get(lobbyId) {
    return this.races.get(lobbyId) || null;
  }

  release(lobbyId) {
    this.races.delete(lobbyId);
  }
}

// One manager per process: every lobby's race is registered here, which is
// what guarantees different racing lobbies never share state.
export const raceLobbyManager = new RaceLobbyManager();
