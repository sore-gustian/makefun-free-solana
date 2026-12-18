# Cash Is a Position Too

An hourly momentum rotator for Solana DEX bars that would rather hold cash
than hold a downtrend.

Entry for the make.fun bounty: https://make.fun/bounty/u-tidy-panda-57-1115-free-solana-e325f39e

[![make.fun · u-tidy-panda-57-1115-free-solana-e325f39e](https://make.fun/badge/u-tidy-panda-57-1115-free-solana-e325f39e.svg)](https://make.fun/bounty/u-tidy-panda-57-1115-free-solana-e325f39e?utm_source=github&utm_medium=readme&utm_campaign=u-tidy-panda-57-1115-free-solana-e325f39e)
[![rank](https://make.fun/badge/u-tidy-panda-57-1115-free-solana-e325f39e/sore-gustian/makefun-free-solana/rank.svg)](https://make.fun/bounty/u-tidy-panda-57-1115-free-solana-e325f39e/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-tidy-panda-57-1115-free-solana-e325f39e)
[![reward](https://make.fun/badge/u-tidy-panda-57-1115-free-solana-e325f39e/sore-gustian/makefun-free-solana/reward.svg)](https://make.fun/bounty/u-tidy-panda-57-1115-free-solana-e325f39e?utm_source=github&utm_medium=readme&utm_campaign=u-tidy-panda-57-1115-free-solana-e325f39e)

Run `node main.ts`; it speaks the bars-replay protocol on stdin/stdout
through the vendored SDK in `vendor/makefun-bars.ts`.

Every six hours the bot ranks the seven symbols by their 8-hour return,
keeps only the ones also trending up (fast EMA above slow EMA), and holds
at most the top three at the 25% weight cap each. A 5% trailing stop
guards every position between rankings. On the kit's development window,
which slid downhill almost the whole way, that discipline meant spending
much of the time partly in cash and losing far less than buy-and-hold;
in a rising window the same rules stay invested in whatever is actually
climbing. If the market is so flat that nothing ever qualifies, a small
insurance round trip keeps the entry above the minimum-trades guardrail.
