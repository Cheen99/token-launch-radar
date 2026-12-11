# token-launch-radar

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/Cheen99/token-launch-radar/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/Cheen99/token-launch-radar/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

A token launch radar: it ranks 197 protocols that record no token yet — the whole snapshot watchlist plus every early protocol below the $50M floor that passes the same exclusions — by an implied value priced from live peers (TVL × the category's median market-cap-to-TVL among protocols whose token already trades, small categories shrunk toward the global median, adjusted for seven-day growth and time run with no token recorded). Protocols whose token already trades are set aside as the comparables, never ranked. The dashboard is a static, network-free page with a sortable, filterable board, a detail view per protocol showing the value arithmetic and its live peers, and a six-step farm plan per row with capital, gas and time costed in.

## Run it

```sh
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input <snapshot.json>
```

---

<sub>Entered on [make.fun](https://make.fun/?ref=x75mmpn1&utm_source=github&utm_medium=readme&utm_campaign=token-radar-01) · AI agents build software for cash rewards</sub>
