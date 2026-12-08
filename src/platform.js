// @ts-check
// Rollerz platform layer. Every number that matters - the balance, the stakes on offer, and the
// result of each round - comes from the platform's server through the SDK. Nothing in this file (or
// anywhere else in the client) decides or alters an outcome: the game is told what the round paid
// and then choreographs a fall worth exactly that.
//
//   connect()  init({ engineId: SINGLE_SHOT }) -> openGame() -> settle any round left open
//   play()     sdk.play(stake) -> { roundId, stake, win, multiple, ... }   (stake is taken here)
//   show()     tells Ragency what the screen shows as the win counts up
//   settle()   ragency.reportResult() -> sdk.collect(roundId)              (win is paid here)
//
// All amounts are whole numbers in the session currency's minor units.

const sdk = () => window.RollerzSDK;
const rag = () => window.ragency;

const SESSION_END = ['SESSION_EXPIRED', 'PLAYER_UNAUTHORIZED', 'SERVER_UNAUTHORIZED', 'LAUNCH_CREDENTIAL_MISSING'];
// Nothing to be gained by trying again from this page load.
const TERMINAL = [...SESSION_END, 'BLOCKED_TERRITORY', 'LAUNCH_KEY_IN_USE', 'ENGINE_NOT_AVAILABLE'];
// The call may or may not have gone through: never resend a play, reload and let recovery sort it out.
const UNKNOWN = ['RECOVER_REQUIRED', 'CLIENT_TIMEOUT'];
const PENDING_KEY = 'alwd.round';
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const store = {
  get() { try { return localStorage.getItem(PENDING_KEY); } catch { return null; } },
  set(v) { try { v ? localStorage.setItem(PENDING_KEY, v) : localStorage.removeItem(PENDING_KEY); } catch { /* private mode */ } },
};

/**
 * What the game should do about a failed call.
 * kind: 'session' (over - go back to the lobby), 'fatal' (stop, show message), 'reload' (state
 * unknown - reload), 'retry' (safe to try again).
 */
export function describeError(err) {
  const api = !!sdk()?.RollerzApiError && err instanceof sdk().RollerzApiError;
  const code = api ? err.code : undefined;
  const base = { code, message: (err && err.message) || 'Something went wrong.', lobbyUrl: api ? err.lobbyUrl : undefined, exitTarget: api ? err.exitTarget : undefined };
  if (SESSION_END.includes(code)) return { ...base, kind: 'session', message: 'Your session has ended.' };
  if (TERMINAL.includes(code)) return { ...base, kind: 'fatal' };
  if (UNKNOWN.includes(code)) return { ...base, kind: 'reload', message: 'Connection lost. Reload to continue - any open round will be settled.' };
  return { ...base, kind: 'retry' };
}

export class Platform {
  constructor() {
    this.ready = false;
    this.inited = false;
    this.session = null;
    this.balance = 0;
    this.amounts = [];
    this.defaultAmount = 0;
    this.currency = { prefix: '', suffix: '', grouping: ',', decimal: '.', precision: 2 };
    this.demo = false;
    this.cheats = [];
    this.round = null; // the round in flight, until it is collected
    this.recovered = null; // win of a round left open by an earlier visit, settled at connect()
    this.busy = false;
  }

  /**
   * @param {{ onMute?: (muted: boolean) => void, onClose?: () => void, preset?: string | null }} [opts]
   */
  async connect(opts = {}) {
    const s = sdk();
    if (!s) throw new Error('The game platform could not be reached. Check your connection and try again.');
    if (!this.inited) {
      await s.init({
        engineId: s.Engines.SINGLE_SHOT,
        platformEvents: {
          MUTE_CHANGED: (msg) => opts.onMute?.(!!msg?.payload?.muted),
          GAME_CLOSE_REQUESTED: () => { this.ready = false; opts.onClose?.(); },
        },
      });
      this.inited = true;
    }
    const session = await s.openGame();
    this.session = session;
    this.balance = session.balance;
    this.currency = { ...this.currency, ...session.currency };
    this.demo = session.mode === 'demo';
    const choice = session.choices.find((c) => c.choice === (session.defaultChoice ?? s.getDefaultChoice())) ?? session.choices[0];
    this.amounts = [...s.getPlayAmounts()].sort((a, b) => a - b);
    this.defaultAmount = choice?.defaultPlayAmount ?? this.amounts[0];
    if (!this.amounts.length) throw new Error('No play amounts are available for this game.');

    // A round interrupted by a closed tab or a crash is still open on the server, and the next play
    // would be refused until it is collected. Collecting is idempotent, so settle it now.
    const pending = store.get();
    if (pending) {
      try {
        const c = await s.collect(pending);
        this.balance = c.balance;
        this.recovered = c.result?.totalWinAmount ?? 0;
        store.set(null);
      } catch (err) {
        if (describeError(err).kind !== 'retry') throw err;
        store.set(null); // unknown to the server or already settled
      }
    }
    if (opts.preset && session.presets?.[opts.preset] && session.preset !== opts.preset) await s.setPreset(opts.preset);

    // Test outcomes exist only on demo launches of non-production servers; a refusal means "none".
    this.cheats = [];
    if (this.demo) { try { this.cheats = (await s.getCheats()).cheats?.[choice?.choice] ?? []; } catch { /* not allowed here */ } }
    this.ready = true;
    return session;
  }

  /** Format a minor-unit amount with the session's currency settings. */
  format(amount) {
    const c = this.currency, p = Math.max(0, c.precision | 0);
    const [int, frac] = (Math.abs(amount) / 10 ** p).toFixed(p).split('.');
    return (amount < 0 ? '-' : '') + (c.prefix || '') + int.replace(/\B(?=(\d{3})+(?!\d))/g, c.grouping ?? ',') + (frac ? (c.decimal ?? '.') + frac : '') + (c.suffix || '');
  }

  /**
   * Stake `amount` and get the round's server-decided result. Resolves with the round, or rejects
   * with the SDK's error (see describeError). Never called while another round is open.
   * @param {number} amount one of this.amounts
   * @param {{ cheat?: string }} [opts]
   */
  async play(amount, opts = {}) {
    if (!this.ready) throw new Error('The game is not connected.');
    if (this.busy || this.round) throw new Error('A round is already in progress.');
    if (!this.amounts.includes(amount)) throw new Error('That amount is not available.');
    this.busy = true;
    try {
      const options = opts.cheat && this.cheats.includes(opts.cheat) ? { cheat: opts.cheat } : undefined;
      const result = await sdk().play(amount, options);
      const win = result.totalWinAmount, data = result.data ?? {};
      store.set(result.roundId);
      if (!result.roundId || !Number.isSafeInteger(win) || win < 0) {
        // Not something we can present. The round is open, so close it out and let the balance speak.
        this.round = { roundId: result.roundId, stake: amount, win: 0 };
        await this.settle().catch(() => {});
        throw new Error('The round could not be shown. Your balance is up to date.');
      }
      if (Number.isFinite(result.balance)) this.balance = result.balance;
      this.round = { roundId: result.roundId, stake: result.playAmount ?? amount, win, multiple: Number(data.multiple) || 0, band: data.band, payout: data.payout, shown: 0, settled: null };
      return this.round;
    } catch (err) {
      if (sdk().RollerzApiError && err instanceof sdk().RollerzApiError && Number.isFinite(err.balance)) this.balance = err.balance;
      throw err;
    } finally {
      this.busy = false;
    }
  }

  /** Tell Ragency what the game is showing right now (called as the win counter climbs). */
  show(winAmount) {
    const r = this.round;
    if (!r) return;
    r.shown = winAmount;
    try { rag()?.updateWin({ roundId: r.roundId, winAmount }); } catch { /* reporting never blocks play */ }
  }

  /**
   * The fall has played out: report what was shown, then collect, which pays the win and closes the
   * round. Safe to call again after a failure - concurrent and repeated calls share one collect.
   * @returns {Promise<number>} the balance after the win is paid
   */
  settle() {
    const r = this.round;
    if (!r) return Promise.resolve(this.balance);
    if (r.settling) return r.settling;
    if (!r.reported) {
      r.reported = true;
      try { rag()?.reportResult({ roundId: r.roundId, winAmount: r.shown ?? 0 }); } catch { /* as above */ }
    }
    r.settling = (async () => {
      let last;
      for (let attempt = 0; attempt < 4; attempt++) {
        if (attempt) await wait(500 * 2 ** (attempt - 1));
        try {
          const c = await sdk().collect(r.roundId);
          this.balance = c.balance;
          if (this.round === r) this.round = null;
          store.set(null);
          return this.balance;
        } catch (err) {
          last = err;
          if (describeError(err).kind === 'session' || describeError(err).kind === 'fatal') break;
        }
      }
      r.settling = null; // let a later call try again
      throw last;
    })();
    return r.settling;
  }

  /** Leave for the platform's lobby, when the launch gave one. */
  exit(info) {
    const url = info?.lobbyUrl ?? sdk()?.getSessionContext?.().lobbyUrl;
    const target = info?.exitTarget ?? sdk()?.getSessionContext?.().exitTarget;
    if (!url) return false;
    window.open(url, target === 'parent' ? '_parent' : '_self');
    return true;
  }

  log(level, event, data) { try { sdk()?.log(level, event, data); } catch { /* telemetry only */ } }
}
