// Token launch radar: the value model, the board builder and the farm-plan
// generator. Everything here is derived from the snapshot's own figures; no
// protocol is ever special-cased by name.
//
// The model prices a protocol that records no token the way the market already
// prices its live peers:
//
//   implied value = TVL x category ratio x growth factor x endurance factor
//
// - category ratio: the median market-cap / TVL of the protocols in the same
//   category whose token already trades (mcap recorded), so a lending market
//   is priced like lending markets and a DEX like DEXes. Categories with too
//   few live peers fall back to the median across every live protocol.
// - growth factor: the seven-day TVL change, damped, so a hot week lifts the
//   estimate a little and a bleeding week cuts it, never by more than 16%.
// - endurance factor: how long the protocol has run with no token recorded.
//   A protocol that has held real TVL for two years without launching is a
//   more credible launch candidate than one listed last month, so the factor
//   ramps from 0.82 toward 1.00 with log age.
//
// Protocols whose token already trades are never ranked: they are the
// comparables, listed separately. Wrapped, staked and bridged products of
// live tokens are set aside with them, mirroring the watchlist's own rule.

export interface SnapshotProtocol {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

export interface Snapshot {
  as_of: string;
  floor_usd: number;
  protocols: SnapshotProtocol[];
  watchlist: string[];
}

export interface BoardRow {
  slug: string;
  name: string;
  rank: number;
  implied_value_usd: number;
  farm_steps: string[];
  category: string;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  age_days: number | null;
  signal: number;
  watchlist: boolean;
  ratio: number;
  ratio_peers: number;
  growth_factor: number;
  endurance_factor: number;
}

export interface LiveRow {
  slug: string;
  name: string;
  category: string;
  tvl_usd: number;
  mcap_usd: number;
  ratio: number;
}

export interface RadarData {
  as_of: string;
  floor_usd: number;
  protocol_count: number;
  pre_token_count: number;
  live_count: number;
  watchlist_count: number;
  global_ratio: number;
  ratios: { category: string; ratio: number; peers: number }[];
  rows: BoardRow[];
  live: LiveRow[];
  peers: Record<string, LiveRow[]>;
}

/** Board size: the whole watchlist plus the strongest early protocols below the floor. */
export const BOARD_ROWS = 240;
/** A category needs at least this many live peers before its own median is trusted. */
const MIN_CATEGORY_PEERS = 3;
/** Ratios are clipped so one outlier peer cannot price a whole category. */
const RATIO_MIN = 0.02;
const RATIO_MAX = 8;

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/** Parse and lightly validate the sealed snapshot. */
export function parseSnapshot(text: string): Snapshot {
  const raw = JSON.parse(text) as Record<string, unknown>;
  const protocols = raw.protocols as SnapshotProtocol[];
  if (!Array.isArray(protocols) || protocols.length === 0) throw new Error('snapshot holds no protocols');
  return {
    as_of: String(raw.as_of),
    floor_usd: Number(raw.floor_usd),
    protocols,
    watchlist: (raw.watchlist as string[]).map(String),
  };
}

/** Whole days between the snapshot date and the day DefiLlama began tracking a protocol. */
export function ageDays(asOf: string, listedAt: string | null): number | null {
  if (!listedAt) return null;
  const ms = Date.parse(`${asOf}T00:00:00Z`) - Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(ms)) return null;
  return Math.max(0, Math.floor(ms / 86_400_000));
}

/** True when the snapshot records no token for the protocol. */
export const recordsNoToken = (p: SnapshotProtocol): boolean => p.gecko_id === null && p.symbol === null;

const SET_ASIDE_CATEGORIES = new Set([
  'Bridge',
  'Canonical Bridge',
  'Cross Chain Bridge',
  'Liquid Staking',
  'Liquid Restaking',
  'Restaked BTC',
  'CEX',
]);
const EXCHANGE_PREFIXES = ['binance', 'coinbase', 'bybit', 'kraken', 'bitget', 'okx', 'bitfinex', 'gemini'];

/**
 * A wrapped, staked or bridged product of a token that already trades, or an
 * exchange's own product: the same exclusions the watchlist rule applies, so
 * the early rows below the floor are held to the watchlist's standard.
 */
export function isSetAside(p: SnapshotProtocol): boolean {
  if (p.category !== null && SET_ASIDE_CATEGORIES.has(p.category)) return true;
  const name = p.name.trim();
  if (/\s(?:v\d+(?:\.\d+)?|\d+\.0)$/i.test(name)) return true;
  if (/\b(?:wrapped|staked|staking)\b/i.test(name)) return true;
  const lower = name.toLowerCase();
  return EXCHANGE_PREFIXES.some((prefix) => lower === prefix || lower.startsWith(`${prefix} `));
}

/** Median mcap/TVL per category from live peers, with the global median as fallback. */
export function categoryRatios(snapshot: Snapshot): {
  global: number;
  byCategory: Map<string, { ratio: number; peers: number }>;
} {
  const all: number[] = [];
  const perCategory = new Map<string, number[]>();
  for (const p of snapshot.protocols) {
    if (recordsNoToken(p) || p.mcap_usd === null || p.tvl_usd <= 0) continue;
    const ratio = clamp(p.mcap_usd / p.tvl_usd, RATIO_MIN, RATIO_MAX);
    all.push(ratio);
    const key = p.category ?? 'Uncategorised';
    const list = perCategory.get(key) ?? [];
    list.push(ratio);
    perCategory.set(key, list);
  }
  const global = all.length > 0 ? median(all) : 0.5;
  const byCategory = new Map<string, { ratio: number; peers: number }>();
  for (const [category, values] of perCategory) {
    if (values.length >= MIN_CATEGORY_PEERS) {
      // Shrink small categories toward the global median: three peers should
      // bend the price, not dictate it. Weight grows with the peer count.
      const weight = values.length / (values.length + 4);
      const ratio = weight * median(values) + (1 - weight) * global;
      byCategory.set(category, { ratio, peers: values.length });
    }
  }
  return { global, byCategory };
}

/** The three factors of the model for one protocol, and the implied value they give. */
export function impliedValue(
  p: SnapshotProtocol,
  asOf: string,
  ratios: ReturnType<typeof categoryRatios>,
): { implied: number; ratio: number; ratioPeers: number; growth: number; endurance: number; age: number | null } {
  const category = p.category ?? 'Uncategorised';
  const found = ratios.byCategory.get(category);
  const ratio = found ? found.ratio : ratios.global;
  const ratioPeers = found ? found.peers : 0;
  const growth = 1 + clamp(p.change_7d ?? 0, -40, 40) * 0.004;
  const age = ageDays(asOf, p.listed_at);
  const endurance = age === null ? 0.95 : 0.82 + 0.18 * Math.min(1, Math.log1p(age) / Math.log1p(900));
  const implied = Math.max(1, Math.round(p.tvl_usd * ratio * growth * endurance));
  return { implied, ratio, ratioPeers, growth, endurance, age };
}

/**
 * A 0-100 display score blending size, momentum, endurance and chain reach.
 * Rank itself is the implied value; the signal is the at-a-glance summary.
 */
export function signalScore(p: SnapshotProtocol, age: number | null, maxTvl: number): number {
  const size = clamp((Math.log10(Math.max(p.tvl_usd, 1)) - Math.log10(5_000_000)) /
    Math.max(0.1, Math.log10(maxTvl) - Math.log10(5_000_000)), 0, 1);
  const momentum = (clamp(p.change_7d ?? 0, -20, 20) + 20) / 40;
  const endurance = age === null ? 0.7 : Math.min(1, Math.log1p(age) / Math.log1p(900));
  const reach = Math.min(1, p.chains.length / 6);
  return Math.round(100 * (0.45 * size + 0.2 * momentum + 0.2 * endurance + 0.15 * reach));
}

/** Build the ranked board: every watchlist protocol, then the best early rows below the floor. */
export function buildBoard(snapshot: Snapshot): { rows: BoardRow[]; ratios: ReturnType<typeof categoryRatios> } {
  const ratios = categoryRatios(snapshot);
  const watchlist = new Set(snapshot.watchlist);
  const maxTvl = Math.max(...snapshot.protocols.filter(recordsNoToken).map((p) => p.tvl_usd));

  const scored = snapshot.protocols
    .filter(recordsNoToken)
    .filter((p) => watchlist.has(p.slug) || !isSetAside(p))
    .map((p) => ({ p, value: impliedValue(p, snapshot.as_of, ratios) }))
    .sort((a, b) => b.value.implied - a.value.implied || (a.p.slug < b.p.slug ? -1 : 1));

  const chosen: typeof scored = [];
  const taken = new Set<string>();
  for (const entry of scored) {
    if (watchlist.has(entry.p.slug)) {
      chosen.push(entry);
      taken.add(entry.p.slug);
    }
  }
  for (const entry of scored) {
    if (chosen.length >= BOARD_ROWS) break;
    if (taken.has(entry.p.slug)) continue;
    chosen.push(entry);
    taken.add(entry.p.slug);
  }
  chosen.sort((a, b) => b.value.implied - a.value.implied || (a.p.slug < b.p.slug ? -1 : 1));

  const rows = chosen.map(({ p, value }, i) => ({
    slug: p.slug,
    name: p.name,
    rank: i + 1,
    implied_value_usd: value.implied,
    farm_steps: farmSteps(p, value.age),
    category: p.category ?? 'Uncategorised',
    chains: p.chains,
    tvl_usd: p.tvl_usd,
    change_7d: p.change_7d,
    age_days: value.age,
    signal: signalScore(p, value.age, maxTvl),
    watchlist: watchlist.has(p.slug),
    ratio: Number(value.ratio.toFixed(4)),
    ratio_peers: value.ratioPeers,
    growth_factor: Number(value.growth.toFixed(4)),
    endurance_factor: Number(value.endurance.toFixed(4)),
  }));
  return { rows, ratios };
}

/** The already-launched set: the comparables the model prices from, never ranked. */
export function liveRows(snapshot: Snapshot, limit: number): LiveRow[] {
  return snapshot.protocols
    .filter((p) => !recordsNoToken(p) && p.mcap_usd !== null)
    .sort((a, b) => (b.mcap_usd ?? 0) - (a.mcap_usd ?? 0) || (a.slug < b.slug ? -1 : 1))
    .slice(0, limit)
    .map((p) => ({
      slug: p.slug,
      name: p.name,
      category: p.category ?? 'Uncategorised',
      tvl_usd: p.tvl_usd,
      mcap_usd: p.mcap_usd ?? 0,
      ratio: p.tvl_usd > 0 ? Number(((p.mcap_usd ?? 0) / p.tvl_usd).toFixed(3)) : 0,
    }));
}

/** Top live peers per category, for the detail view's "priced like" panel. */
export function peersByCategory(snapshot: Snapshot): Record<string, LiveRow[]> {
  const byCategory = new Map<string, LiveRow[]>();
  for (const row of liveRows(snapshot, snapshot.protocols.length)) {
    const list = byCategory.get(row.category) ?? [];
    if (list.length < 3) list.push(row);
    byCategory.set(row.category, list);
  }
  return Object.fromEntries([...byCategory.entries()].sort(([a], [b]) => (a < b ? -1 : 1)));
}

/** Assemble everything the dashboard reads, from the same board board.json carries. */
export function buildRadar(snapshot: Snapshot): RadarData {
  const { rows, ratios } = buildBoard(snapshot);
  const preToken = snapshot.protocols.filter(recordsNoToken).length;
  return {
    as_of: snapshot.as_of,
    floor_usd: snapshot.floor_usd,
    protocol_count: snapshot.protocols.length,
    pre_token_count: preToken,
    live_count: snapshot.protocols.length - preToken,
    watchlist_count: snapshot.watchlist.length,
    global_ratio: Number(ratios.global.toFixed(4)),
    ratios: [...ratios.byCategory.entries()]
      .map(([category, v]) => ({ category, ratio: Number(v.ratio.toFixed(3)), peers: v.peers }))
      .sort((a, b) => b.peers - a.peers || (a.category < b.category ? -1 : 1)),
    rows,
    live: liveRows(snapshot, 12),
    peers: peersByCategory(snapshot),
  };
}

/** The dashboard's data as a script the page loads beside itself; no fetch, no network. */
export function dataScript(radar: RadarData): string {
  return `window.RADAR = ${JSON.stringify(radar)};\n`;
}

/** The gate's board rules, checked here so a bad board fails before it is written. */
export function boardIssue(rows: BoardRow[], snapshot: Snapshot): string | null {
  if (rows.length < 100 || rows.length > 4000) return `${rows.length} rows, outside 100-4000`;
  const slugs = new Set(snapshot.protocols.map((p) => p.slug));
  const seen = new Set<string>();
  let previous = Number.POSITIVE_INFINITY;
  for (const [i, row] of rows.entries()) {
    if (!slugs.has(row.slug)) return `row ${i + 1} names ${row.slug}, not in the snapshot`;
    if (seen.has(row.slug)) return `${row.slug} appears twice`;
    seen.add(row.slug);
    if (row.rank !== i + 1) return `rank ${row.rank} at position ${i + 1}`;
    if (!Number.isInteger(row.implied_value_usd) || row.implied_value_usd <= 0) return `${row.slug} implied value`;
    if (row.implied_value_usd > previous) return `implied value rises at rank ${row.rank}`;
    previous = row.implied_value_usd;
    if (row.farm_steps.length < 3 || row.farm_steps.length > 12) return `${row.slug} farm step count`;
    for (const step of row.farm_steps) {
      const len = step.trim().length;
      if (len < 20 || len > 600) return `${row.slug} farm step of ${len} characters`;
    }
  }
  for (const slug of snapshot.watchlist) {
    if (!seen.has(slug)) return `watchlist protocol ${slug} is missing`;
  }
  return null;
}

// ------------------------------------------------------------ farm plans
//
// A plan is six concrete steps: fund the cheapest chain the protocol runs on,
// take the category's core position, add a second surface, keep a cadence,
// watch the launch signals, and size the risk. Capital, gas and time all
// scale with the protocol's own figures, so two rows rarely read alike.

/** Typical all-in cost of one transaction, in dollars, by chain. */
const GAS_USD: Record<string, number> = {
  Ethereum: 4.0, Arbitrum: 0.15, Base: 0.05, Optimism: 0.1, Polygon: 0.02,
  Binance: 0.3, Solana: 0.005, Avalanche: 0.1, Linea: 0.05, Scroll: 0.08,
  Monad: 0.02, 'Hyperliquid L1': 0.05, Tron: 1.5, Bitcoin: 6.0, Berachain: 0.05,
  Sonic: 0.02, Unichain: 0.03, Ink: 0.03, Plasma: 0.05, Sui: 0.02, Stellar: 0.01,
  Algorand: 0.01, Flare: 0.05, Katana: 0.03, Pharos: 0.02, Mezo: 0.05,
};

const gasOf = (chain: string): number => GAS_USD[chain] ?? 0.25;

function money(usd: number): string {
  if (usd >= 1000) return `$${Math.round(usd).toLocaleString('en-US')}`;
  if (usd >= 1) return `$${usd.toFixed(usd >= 10 ? 0 : 2)}`;
  if (usd >= 0.01) return `${Math.round(usd * 100)} cents`;
  return 'under a cent';
}

function compactUsd(usd: number): string {
  if (usd >= 1e9) return `$${(usd / 1e9).toFixed(2)}B`;
  if (usd >= 1e6) return `$${(usd / 1e6).toFixed(usd >= 1e8 ? 0 : 1)}M`;
  return money(usd);
}

/** Capital band for a position, scaled to how much TVL the protocol already holds. */
function capitalBand(tvl: number): [number, number] {
  if (tvl >= 500_000_000) return [2000, 10000];
  if (tvl >= 100_000_000) return [1000, 5000];
  if (tvl >= 25_000_000) return [500, 2500];
  return [250, 1000];
}

interface Playbook {
  /** The core position, as an imperative phrase taking the capital band. */
  core: (capital: string, chain: string) => string;
  /** The second surface of activity. */
  second: string;
  /** What to watch for. */
  watch: string;
}

const PLAYBOOKS: Record<string, Playbook> = {
  'Risk Curators': {
    core: (c, chain) => `Deposit ${c} of USDC or ETH into its curated vaults on ${chain} — pick the vault with the longest track record, not the highest APY, and keep the receipt token in the same wallet.`,
    second: 'Spread across two vaults with different collateral mixes and rebalance once a month; curators have historically rewarded depositors who stayed through a full quarter, not size alone.',
    watch: 'Watch for a points or loyalty programme in its vault UI and for curator-fee governance posts; either is the usual precursor to a token.',
  },
  'Onchain Capital Allocator': {
    core: (c, chain) => `Deposit ${c} into its allocator vaults on ${chain} and leave the position compounding; allocators track time-weighted balances, so early size beats late size.`,
    second: 'Add a second deposit on another chain it supports if gas there is cheap, and vote or delegate in any governance poll it runs.',
    watch: 'Watch for epoch or season announcements and for the allocator taking on new strategy partners; both precede incentive programmes.',
  },
  RWA: {
    core: (c, chain) => `Complete its KYC (15-30 minutes, passport or ID) and buy ${c} of its tokenised treasury or credit product on ${chain}; RWA points, where they exist, are gated by verified identity.`,
    second: 'Hold through at least one full yield cycle (30-90 days) and reinvest the payout once; churn in and out reads as mercenary capital.',
    watch: 'Watch for a retail tier opening or a points programme for verified holders; accredited-only products rarely airdrop before they open up.',
  },
  CDP: {
    core: (c, chain) => `Lock ${c} of ETH or LST collateral on ${chain} and mint its stablecoin at a conservative 200%+ ratio, then park the minted stablecoin in its own savings or stability pool.`,
    second: 'Keep the position open for 60+ days and top up collateral on dips rather than closing; CDP systems reward debt that stays outstanding.',
    watch: 'Watch the stablecoin peg and any fee-switch or governance-token discussion; a CDP without a governance token is a standing launch candidate.',
  },
  Dexs: {
    core: (c, chain) => `Provide ${c} of liquidity to its deepest stable or blue-chip pool on ${chain} and route a few real swaps a week through it (aim for $500+ weekly volume).`,
    second: 'Hold the LP position through at least two fee epochs and try its newer features (limit orders, perps, aggregator) once each; breadth of use is what past DEX airdrops scored.',
    watch: 'Watch for a points dashboard, a fee-sharing vote, or LP incentive seasons; DEX tokens usually follow a points season by one quarter.',
  },
  Lending: {
    core: (c, chain) => `Supply ${c} of a stablecoin or ETH on ${chain}, then borrow 30-50% against it and re-supply once — a modest loop that registers both sides of the market without liquidation risk.`,
    second: 'Keep the health factor above 1.8, add a second collateral type, and stay supplied for 90 days; lending airdrops have consistently paid time-weighted suppliers.',
    watch: 'Watch for a points programme or a safety-module announcement; lending markets launch governance tokens once risk parameters stabilise.',
  },
  Yield: {
    core: (c, chain) => `Deposit ${c} into its flagship yield vault on ${chain} and let it compound for at least 60 days; yield protocols snapshot balances, so duration matters more than timing.`,
    second: 'Split a smaller amount into a second, newer vault — early depositors in new strategies are the cohort most often singled out.',
    watch: 'Watch for boosted-yield seasons or a lock-for-points option; a lock option is the clearest pre-token signal a yield protocol gives.',
  },
  'Yield Aggregator': {
    core: (c, chain) => `Deposit ${c} into its auto-compounding vaults on ${chain}, favouring the vaults with the most TVL and the longest history.`,
    second: 'Migrate once when it launches a new vault version rather than withdrawing; migrations are a classic loyalty filter.',
    watch: 'Watch for vault-version launches and fee-change posts; aggregators tend to tokenise when they need to incentivise new vaults.',
  },
  'Basis Trading': {
    core: (c, chain) => `Deposit ${c} of stablecoins into its delta-neutral vault on ${chain}; check the funding-rate history first and size for a 8-15% APY that can dip to zero in quiet markets.`,
    second: 'Hold a full quarter and add on funding-rate dips; basis vaults have rewarded depositors who stayed through a negative-funding week.',
    watch: 'Watch for a points programme tied to vault shares and for capacity raises; capacity raises usually come with an incentive budget.',
  },
  Restaking: {
    core: (c, chain) => `Restake ${c} of ETH or LSTs through it on ${chain} and delegate to an operator with a clean slashing record; keep the receipt and do not wrap it further.`,
    second: 'Stay restaked through at least one operator-set change or AVS launch and claim any interim rewards in the same wallet.',
    watch: 'Watch for AVS launches and slashing going live; restaking tokens have historically followed the first real AVS cohort.',
  },
  'Collateral Markets': {
    core: (c, chain) => `Deposit ${c} of collateral into its vaults on ${chain} and delegate to a network or operator; collateral markets score both the deposit and the delegation.`,
    second: 'Hold 90+ days and join its testnet or governance forum with the same wallet; early delegators are a named cohort in past launches.',
    watch: 'Watch for new networks onboarding and for a points ledger going public; both mark the run-up to a token.',
  },
  Chain: {
    core: (c, chain) => `Bridge ${c} onto ${chain} and use its native apps weekly: one swap, one lend or stake, one NFT or game interaction, each from the same wallet.`,
    second: 'Keep a balance on-chain for 90 days and transact in at least 8 separate weeks; chain airdrops score active weeks and distinct contracts, not raw volume.',
    watch: 'Watch for a testnet-to-mainnet points conversion or a foundation announcement; chains telegraph launches a season ahead.',
  },
  Payments: {
    core: (c, chain) => `Route real payments through it on ${chain} — even ${c} cycled in small transfers counts more than one large deposit, because payment networks score transaction count and counterparties.`,
    second: 'Transact weekly for two months and open channels or balances on a second route if it offers one.',
    watch: 'Watch for merchant or volume milestones in its announcements; payment tokens follow usage thresholds.',
  },
  Insurance: {
    core: (c, chain) => `Stake ${c} in its cover or underwriting pool on ${chain} after reading the lock-up (often 30-90 days); underwriters are the constituency an insurance token governs.`,
    second: 'Buy one small cover policy as well, so the wallet appears on both sides of the market.',
    watch: 'Watch for claims votes and pool-capacity raises; governance over claims is what the eventual token will control.',
  },
  'Stablecoin Wrapper': {
    core: (c, chain) => `Mint or buy ${c} of its wrapped stablecoin on ${chain} and hold it in a yield-bearing position inside its own ecosystem rather than idle.`,
    second: 'Use it as collateral or LP on one partner protocol and hold 60+ days; wrapper issuers reward balances that stay in-ecosystem.',
    watch: 'Watch for new chain deployments and reserve attestations; expansion phases are when incentive budgets appear.',
  },
  CeDeFi: {
    core: (c, chain) => `Deposit ${c} into its yield product on ${chain} only after checking withdrawal terms — CeDeFi lock-ups run 30-180 days and early exit can forfeit yield.`,
    second: 'Keep the deposit through one full term and roll it once; completed terms are the loyalty signal here.',
    watch: 'Watch for proof-of-reserves publications and any points or loyalty tier; opacity is the risk, transparency the launch signal.',
  },
  'Governance Incentives': {
    core: (c, chain) => `Deposit ${c} into its incentivised vaults on ${chain} and vote in every gauge or bribe round it runs; voting history is the asset being farmed.`,
    second: 'Lock a small amount for the longest term it offers if the lock is under 6 months; lockers are the first cohort named in past launches.',
    watch: 'Watch for gauge-weight changes and new partner bribes; a governance layer without its own token is unfinished by design.',
  },
  'Staking Pool': {
    core: (c, chain) => `Stake ${c} in its pool on ${chain} and leave it staked for 90+ days, claiming rewards in the same wallet rather than auto-selling.`,
    second: 'Add a second, smaller stake a month later; staggered entries read as a real user, one lump reads as a farmer.',
    watch: 'Watch for validator-set changes and reward-rate votes; staking pools tokenise to govern the validator set.',
  },
  'Leveraged Farming': {
    core: (c, chain) => `Open a conservative leveraged farm on ${chain} with ${c} of collateral at under 2x leverage and a liquidation buffer you can top up within an hour.`,
    second: 'Keep the position 30+ days, harvest rewards weekly, and never let the health factor fall under 1.5.',
    watch: 'Watch for new strategy launches and points multipliers on specific pools; multipliers mark where the incentive budget is going.',
  },
  'Liquidity Manager': {
    core: (c, chain) => `Deposit ${c} into its managed LP vaults on ${chain}, choosing a blue-chip pair; managers score deposit duration across rebalances.`,
    second: 'Stay through at least one range rebalance cycle (2-4 weeks) and add a second pair if fees cover gas.',
    watch: 'Watch for new DEX integrations; each integration is a reason to incentivise depositors with a token.',
  },
  Derivatives: {
    core: (c, chain) => `Trade ${c} of notional on ${chain} across at least 10 sessions — small, real trades in both directions beat one large wash trade, which filters catch.`,
    second: 'Provide margin or LP to its vault as well, and keep weekly volume up for two months.',
    watch: 'Watch for a points-per-volume programme and open-interest milestones; perps tokens follow volume seasons.',
  },
  Synthetics: {
    core: (c, chain) => `Mint or buy ${c} of its synthetic assets on ${chain} and hold a diversified basket for 60+ days, rebalancing monthly.`,
    second: 'Stake collateral in its backing pool if it has one, so the wallet is on both sides.',
    watch: 'Watch for new synthetic listings and collateral-ratio votes; governance over listings is the token\u2019s job.',
  },
  Options: {
    core: (c, chain) => `Sell or buy ${c} of options premium on ${chain} across several expiries; options protocols score premium volume and expiry count.`,
    second: 'Deposit into its vault (covered-call or put-selling) for one full expiry cycle.',
    watch: 'Watch for vault-capacity raises and points for premium volume; both precede incentive tokens.',
  },
  Privacy: {
    core: (c, chain) => `Use its privacy pool on ${chain} with ${c} in several deposits of round sizes, waiting days between deposit and withdrawal as the anonymity set requires.`,
    second: 'Keep a relayer or governance presence if it offers one, and stay active across two months.',
    watch: 'Watch for compliance or viewing-key features shipping; privacy protocols tokenise cautiously and late.',
  },
  Launchpad: {
    core: (c, chain) => `Stake or hold ${c} in its launchpad tiers on ${chain} and join at least two launches, even at minimum allocation; participation count is the score.`,
    second: 'Keep the tier stake locked between launches rather than unstaking after each one.',
    watch: 'Watch for tier restructuring; a launchpad reworking its tiers is usually making room for its own token.',
  },
  Farm: {
    core: (c, chain) => `Stake ${c} of LP in its farm on ${chain}, choosing the pool with the deepest liquidity, and harvest weekly in the same wallet.`,
    second: 'Compound harvests back into the pool for 60 days instead of selling; compounders are the cohort farms keep.',
    watch: 'Watch for emission-schedule changes; a farm cutting emissions is often saving budget for a token launch.',
  },
  Indexes: {
    core: (c, chain) => `Buy and hold ${c} of its index token on ${chain} for 90+ days, adding monthly; index issuers reward holders through rebalances.`,
    second: 'Provide liquidity for the index token on one DEX so the wallet also appears as a market maker.',
    watch: 'Watch for new index launches and methodology votes; governance over methodology is the eventual token.',
  },
  'Token Locker': {
    core: (c, chain) => `Lock ${c} of LP or tokens through it on ${chain} for at least 6 months; lock duration is the one signal a locker can score.`,
    second: 'Lock a second position for a different project; breadth across projects reads as a real user of the locker.',
    watch: 'Watch for fee-sharing announcements; lockers tokenise to share the fees they collect.',
  },
  'Prediction Market': {
    core: (c, chain) => `Trade ${c} across at least 10 markets on ${chain} with genuine positions held to resolution; resolved-market count beats volume here.`,
    second: 'Provide liquidity to two markets and keep a balance ready for headline events, when volume spikes.',
    watch: 'Watch for points-per-volume programmes and market-category expansion; prediction tokens follow liquidity seasons.',
  },
  'AI Agents': {
    core: (c, chain) => `Use its agent product weekly on ${chain} with ${c} of working balance, and keep the same wallet linked to the account.`,
    second: 'Join its community channels with the wallet verified and complete any quest or testnet tasks it posts.',
    watch: 'Watch for usage milestones and a points ledger; agent platforms tokenise around their user count.',
  },
};

const DEFAULT_PLAYBOOK: Playbook = {
  core: (c, chain) => `Deposit ${c} into its main product on ${chain} and keep the position open for at least 60 days; time-weighted balance is the signal almost every pre-token protocol scores.`,
  second: 'Use a second feature of the protocol (a second pool, vault or market) so the wallet shows breadth, and transact in at least 6 separate weeks.',
  watch: 'Watch for a points programme, a governance forum, or a foundation announcement; any of the three usually precedes a token by a quarter.',
};

/** Six concrete farm steps for one protocol, scaled to its own figures. */
export function farmSteps(p: SnapshotProtocol, age: number | null): string[] {
  const category = p.category ?? 'Uncategorised';
  const playbook = PLAYBOOKS[category] ?? DEFAULT_PLAYBOOK;
  const chains = p.chains.length > 0 ? p.chains : ['Ethereum'];
  const cheapest = [...chains].sort((a, b) => gasOf(a) - gasOf(b))[0]!;
  const [low, high] = capitalBand(p.tvl_usd);
  const capital = `${money(low)}-${money(high)}`;
  const gas = gasOf(cheapest);
  const setupGas = money(Math.max(gas * 3, 0.02));
  const ageText = age === null
    ? 'its listing date is unrecorded, so treat the runway as unknown and start now'
    : age >= 730
      ? `it has run ${Math.round(age / 30)} months with no token recorded, so a launch, if it comes, rewards patience already shown`
      : age >= 180
        ? `it has run about ${Math.round(age / 30)} months with no token recorded, early enough that a 90-day position still counts as early`
        : `it is only about ${Math.max(1, Math.round(age / 30))} month(s) into its tracked life, so the earliest cohort is still forming`;
  const changeText = p.change_7d === null
    ? 'its seven-day TVL change is unreported, so check the trend yourself before sizing up'
    : p.change_7d >= 5
      ? `TVL is up ${p.change_7d.toFixed(1)}% in seven days — momentum is real, but do not chase it with size you cannot hold`
      : p.change_7d <= -10
        ? `TVL is down ${Math.abs(p.change_7d).toFixed(1)}% in seven days — stage entries in thirds over two weeks rather than all at once`
        : `TVL moved ${p.change_7d >= 0 ? '+' : ''}${p.change_7d.toFixed(1)}% in seven days, a stable base to farm from`;
  const chainText = chains.length > 1
    ? `It runs on ${chains.length} chains (${chains.slice(0, 4).join(', ')}${chains.length > 4 ? ', and more' : ''}); ${cheapest} is the cheapest seat, ${money(gas)} a transaction.`
    : `It runs only on ${cheapest}, ${money(gas)} a transaction, so batch your actions and avoid dust positions.`;

  return [
    `Set up a fresh wallet and fund it on ${cheapest}: bridge or buy ${capital} of working capital plus about ${setupGas} for gas. ${chainText} Budget 20-40 minutes for setup and keep this wallet only for ${p.name} so its history stays clean.`,
    `${playbook.core(capital, cheapest)} With ${compactUsd(p.tvl_usd)} of TVL already in, that size is meaningful to the protocol without moving its markets.`,
    playbook.second,
    `Keep a weekly cadence for 8-12 weeks: one real transaction a week, rewards claimed in the same wallet, balance never fully withdrawn. ${ageText[0]!.toUpperCase()}${ageText.slice(1)}.`,
    `${playbook.watch} Meanwhile, ${changeText}; if TVL falls 30% from here or withdrawals pause, exit first and ask questions later.`,
    `Size the whole farm at money you can lock for 6 months: smart-contract and depeg risk are real, and no airdrop is promised — the snapshot records no token, which is not proof none exists. If a token launches, claim in week one, sell any unlocked portion in tranches, and keep the wallet for follow-on seasons.`,
  ];
}
