// Pricing data for Copilot cost estimation.
// Token rates: https://docs.github.com/en/copilot/reference/copilot-billing/models-and-pricing
export const PRICING_LAST_UPDATED = '2026-12-29'

/** One earlier price of a model: the rates its calls were billed at before `until`, an ISO 8601
 *  instant in UTC. A model's own fields are its current price; `history` (oldest first) holds what
 *  it cost before, so a call is priced at the rate in force when it was made (ratesAt). Each entry
 *  replaces every rate field, long-context tier included: a tier the entry doesn't list didn't
 *  exist then. An entry is added once a vendor's change has happened, never ahead of it. */
export interface RateHistoryEntry {
  until: string
  inputPerMTok: number
  cacheReadPerMTok: number
  cacheWritePerMTok: number
  outputPerMTok: number
  longContextThresholdTokens?: number
  inputAboveThresholdPerMTok?: number
  outputAboveThresholdPerMTok?: number
  cacheReadAboveThresholdPerMTok?: number
  cacheWriteAboveThresholdPerMTok?: number
}

export interface ModelRates {
  inputPerMTok: number              // USD per 1M input tokens
  cacheReadPerMTok: number          // USD per 1M cache-read tokens (0 if n/a)
  cacheWritePerMTok: number         // USD per 1M cache-write tokens (0 if n/a)
  outputPerMTok: number             // USD per 1M output tokens
  // Optional "long context" tier — same fields and values as src/pricing.ts: a call whose whole prompt
  // (input + cache read + cache write) is over longContextThresholdTokens is billed entirely, output
  // included, at the *AboveThreshold rates. Only ever applied to a single call's tokens (see
  // calcCallCostWithRates); session/day totals are priced flat.
  longContextThresholdTokens?: number
  inputAboveThresholdPerMTok?: number
  outputAboveThresholdPerMTok?: number
  cacheReadAboveThresholdPerMTok?: number
  cacheWriteAboveThresholdPerMTok?: number
  // Set when a source explicitly labels this rate as temporary/promotional rather than the vendor's
  // standard price. Free-text, vendor's own wording — deliberately NOT a machine-checked expiration
  // date. Vendors don't reliably honor their own stated end dates (see claude-sonnet-5's cancelled
  // Sept 1 2026 increase below), so computing "is this still active" would assert a certainty the
  // refresh process can't back up. Displayed as-is on the in-app Pricing page; re-verify promotional
  // rates at the next refresh regardless of whether their stated window has technically passed.
  promoNote?: string
  // Earlier prices, oldest first (RateHistoryEntry). Absent: the model has only ever had these rates.
  history?: RateHistoryEntry[]
}

// Keyed by normalized model ID (lowercase, no date suffix).
export const RATES: Record<string, ModelRates> = {
  // ── OpenAI ─────────────────────────────────────────────────────────────────────────────────────
  // gpt-4.1: re-listed on the pricing page as of 2026-08-07 at real rates (previously assumed delisted/$0 —
  // that turned out to be wrong or stale; correcting to the live page value).
  'gpt-4.1':             { inputPerMTok: 2.00,  cacheReadPerMTok: 0.50,   cacheWritePerMTok: 0, outputPerMTok: 8.00 },
  // gpt-4.1-mini: added 2026-08-12 — confirmed on OpenAI's general API pricing page. Not seen on Copilot's own
  // model list yet.
  'gpt-4.1-mini':        { inputPerMTok: 0.40,  cacheReadPerMTok: 0.10,   cacheWritePerMTok: 0, outputPerMTok: 1.60 },
  // gpt-5-mini: no longer included/$0 as of 2026-07-19 — now billed at standard token rates.
  // (The old `'gpt-5 mini'` space-variant alias key is gone — normalizeCostKey collapses the space to a hyphen.)
  'gpt-5-mini':          { inputPerMTok: 0.25,  cacheReadPerMTok: 0.025,  cacheWritePerMTok: 0, outputPerMTok: 2.00 },
  // gpt-5-mini-fast: OpenAI Fast mode (the old Priority tier), from its Fast mode price table.
  'gpt-5-mini-fast': { inputPerMTok: 0.45, cacheReadPerMTok: 0.045, cacheWritePerMTok: 0, outputPerMTok: 3.60 },
  // older included models kept for historical sessions
  'gpt-4o':              { inputPerMTok: 2.50,  cacheReadPerMTok: 1.25,   cacheWritePerMTok: 0, outputPerMTok: 10.00 },
  'gpt-4o-mini':         { inputPerMTok: 0.15,  cacheReadPerMTok: 0.075,  cacheWritePerMTok: 0, outputPerMTok: 0.60 },
  // gpt-5.1 corrected 2026-08-07 — was $1.75/$14.00, live pricing page now shows $1.25/$10.00 (older-gen model
  // repriced down below gpt-5.2).
  'gpt-5.1':             { inputPerMTok: 1.25,  cacheReadPerMTok: 0.125,  cacheWritePerMTok: 0, outputPerMTok: 10.00 },
  // gpt-5.1-fast: OpenAI Fast mode (the old Priority tier), from its Fast mode price table.
  'gpt-5.1-fast': { inputPerMTok: 2.50, cacheReadPerMTok: 0.25, cacheWritePerMTok: 0, outputPerMTok: 20.00 },
  // gpt-5.1-codex and -max at $1.25/$0.125/$10.00, -mini at $0.25/$0.025/$2.00, corrected 2026-12-29 from each
  // model's own page on OpenAI's API docs (all three now marked shut down, so these rows price older sessions).
  'gpt-5.1-codex': { inputPerMTok: 1.25, cacheReadPerMTok: 0.125, cacheWritePerMTok: 0, outputPerMTok: 10.00 },
  // gpt-5.1-codex-fast: OpenAI Fast mode (the old Priority tier), from its Fast mode price table.
  'gpt-5.1-codex-fast': { inputPerMTok: 2.50, cacheReadPerMTok: 0.25, cacheWritePerMTok: 0, outputPerMTok: 20.00 },
  'gpt-5.1-codex-mini': { inputPerMTok: 0.25, cacheReadPerMTok: 0.025, cacheWritePerMTok: 0, outputPerMTok: 2.00 },
  'gpt-5.1-codex-max': { inputPerMTok: 1.25, cacheReadPerMTok: 0.125, cacheWritePerMTok: 0, outputPerMTok: 10.00 },
  // premium models
  'gpt-5.2':             { inputPerMTok: 1.75,  cacheReadPerMTok: 0.175,  cacheWritePerMTok: 0, outputPerMTok: 14.00 },
  // gpt-5.2-fast: OpenAI Fast mode (the old Priority tier), from its Fast mode price table.
  'gpt-5.2-fast': { inputPerMTok: 3.50, cacheReadPerMTok: 0.35, cacheWritePerMTok: 0, outputPerMTok: 28.00 },
  'gpt-5.2-codex':       { inputPerMTok: 1.75,  cacheReadPerMTok: 0.175,  cacheWritePerMTok: 0, outputPerMTok: 14.00 },
  // gpt-5.3-codex: standard rate reconfirmed present on OpenAI's API pricing page as of 2026-09-28
  // (alongside a separate fast-mode row at $3.50/$0.35/$28.00, not modeled) — the 2026-09-01 refresh's
  // "standard rate is gone" finding turned out to be a temporary page state, not a real change.
  'gpt-5.3-codex':       { inputPerMTok: 1.75,  cacheReadPerMTok: 0.175,  cacheWritePerMTok: 0, outputPerMTok: 14.00 },
  // gpt-5.3-codex-fast: OpenAI Fast mode (the old Priority tier), from its Fast mode price table and the Codex
  // credits page.
  'gpt-5.3-codex-fast': { inputPerMTok: 3.50, cacheReadPerMTok: 0.35, cacheWritePerMTok: 0, outputPerMTok: 28.00 },
  'gpt-5.4':             { inputPerMTok: 2.50,  cacheReadPerMTok: 0.25,   cacheWritePerMTok: 0, outputPerMTok: 15.00,
                           longContextThresholdTokens: 272_000,
                           inputAboveThresholdPerMTok: 5.00, cacheReadAboveThresholdPerMTok: 0.50, outputAboveThresholdPerMTok: 22.50 },
  // gpt-5.4-fast: OpenAI Fast mode (the old Priority tier), from its Fast mode price table.
  'gpt-5.4-fast': { inputPerMTok: 5.00, cacheReadPerMTok: 0.50, cacheWritePerMTok: 0, outputPerMTok: 30.00 },
  'gpt-5.4-mini':        { inputPerMTok: 0.75,  cacheReadPerMTok: 0.075,  cacheWritePerMTok: 0, outputPerMTok: 4.50 },
  // gpt-5.4-mini-fast: OpenAI Fast mode (the old Priority tier), from its Fast mode price table.
  'gpt-5.4-mini-fast': { inputPerMTok: 1.50, cacheReadPerMTok: 0.15, cacheWritePerMTok: 0, outputPerMTok: 9.00 },
  'gpt-5.4-nano':        { inputPerMTok: 0.20,  cacheReadPerMTok: 0.02,   cacheWritePerMTok: 0, outputPerMTok: 1.25 },
  'gpt-5.5':             { inputPerMTok: 5.00,  cacheReadPerMTok: 0.50,   cacheWritePerMTok: 0, outputPerMTok: 30.00,
                           longContextThresholdTokens: 272_000,
                           inputAboveThresholdPerMTok: 10.00, cacheReadAboveThresholdPerMTok: 1.00, outputAboveThresholdPerMTok: 45.00 },
  // gpt-5.5-fast: OpenAI Fast mode (the old Priority tier), from its Fast mode price table.
  'gpt-5.5-fast': { inputPerMTok: 12.50, cacheReadPerMTok: 1.25, cacheWritePerMTok: 0, outputPerMTok: 75.00 },
  // gpt-5.6 family: Luna (small/fast), Terra (mid), Sol (flagship). Corrected 2026-08-07 — Luna and Terra were
  // repriced down (Luna $1.00→$0.20 input, Terra $2.50→$2.00 input), and the whole family gained real cache-write
  // pricing (1.25x input, confirmed across the Copilot docs, OpenAI's pricing page, and the Codex credits page).
  // Long-context surcharge tiers confirmed 2026-08-12 (2x input/cache-read/cache-write, 1.5x output) — Luna's
  // threshold (200K) is lower than Sol/Terra's (272K), per Copilot's pricing page default-tier labels.
  // gpt-5.6-luna, gpt-5.6-terra history: OpenAI's API changelog dates the price cut to 2026-07-30 (Luna
  // $1.00/$6.00, Terra $2.50/$15.00 before it; cache write 1.25x and cache read 0.1x input, tier 2x/1.5x).
  'gpt-5.6-luna': { inputPerMTok: 0.20, cacheReadPerMTok: 0.02, cacheWritePerMTok: 0.25, outputPerMTok: 1.20,
                    longContextThresholdTokens: 200_000,
                    inputAboveThresholdPerMTok: 0.40, cacheReadAboveThresholdPerMTok: 0.04, cacheWriteAboveThresholdPerMTok: 0.50, outputAboveThresholdPerMTok: 1.80,
                    history: [
                      { until: '2026-07-30T00:00:00Z', inputPerMTok: 1.00, cacheReadPerMTok: 0.10, cacheWritePerMTok: 1.25, outputPerMTok: 6.00,
                        longContextThresholdTokens: 200_000, inputAboveThresholdPerMTok: 2.00, cacheReadAboveThresholdPerMTok: 0.20, cacheWriteAboveThresholdPerMTok: 2.50, outputAboveThresholdPerMTok: 9.00 },
                    ] },
  // gpt-5.6-luna-fast: OpenAI Fast mode (the old Priority tier), from its Fast mode price table; cache write (1.25x) and
  // long-context tier (2x input, 1.5x output) derived from the family's shape.
  'gpt-5.6-luna-fast': { inputPerMTok: 0.40, cacheReadPerMTok: 0.04, cacheWritePerMTok: 0.50, outputPerMTok: 2.40,
                         longContextThresholdTokens: 200_000,
                         inputAboveThresholdPerMTok: 0.80, cacheReadAboveThresholdPerMTok: 0.08, cacheWriteAboveThresholdPerMTok: 1.00, outputAboveThresholdPerMTok: 3.60 },
  'gpt-5.6-terra': { inputPerMTok: 2.00, cacheReadPerMTok: 0.20, cacheWritePerMTok: 2.50, outputPerMTok: 12.00,
                     longContextThresholdTokens: 272_000,
                     inputAboveThresholdPerMTok: 4.00, cacheReadAboveThresholdPerMTok: 0.40, cacheWriteAboveThresholdPerMTok: 5.00, outputAboveThresholdPerMTok: 18.00,
                     history: [
                       { until: '2026-07-30T00:00:00Z', inputPerMTok: 2.50, cacheReadPerMTok: 0.25, cacheWritePerMTok: 3.125, outputPerMTok: 15.00,
                         longContextThresholdTokens: 272_000, inputAboveThresholdPerMTok: 5.00, cacheReadAboveThresholdPerMTok: 0.50, cacheWriteAboveThresholdPerMTok: 6.25, outputAboveThresholdPerMTok: 22.50 },
                     ] },
  // gpt-5.6-terra-fast: OpenAI Fast mode (the old Priority tier), from its Fast mode price table; cache write (1.25x) and
  // long-context tier (2x input, 1.5x output) derived from the family's shape.
  'gpt-5.6-terra-fast': { inputPerMTok: 4.00, cacheReadPerMTok: 0.40, cacheWritePerMTok: 5.00, outputPerMTok: 24.00,
                          longContextThresholdTokens: 272_000,
                          inputAboveThresholdPerMTok: 8.00, cacheReadAboveThresholdPerMTok: 0.80, cacheWriteAboveThresholdPerMTok: 10.00, outputAboveThresholdPerMTok: 36.00 },
  // gpt-5.6-sol: at its list price, $5.00/$0.50/$6.25/$30.00 (long context $10.00/$1.00/$12.50/$45.00), from
  // 2026-12-01: OpenAI's API page and the Codex credits page (125/12.5/750 credits ÷25) agree. The history keeps
  // OpenAI's promotion, $4.00/$0.40/$5.00/$20.00 (long context $8.00/$0.80/$10.00/$30.00), from 2026-08-21 (its
  // API changelog) to 2026-11-30. Copilot's page still sells it at $4.00/$0.40/$5.00/$20.00 with no promotional
  // wording; this file keeps the vendor's list price, so a Copilot-sourced session is now overstated by 25%
  // (PRICING_SOURCES.md Known gaps).
  'gpt-5.6-sol': { inputPerMTok: 5.00, cacheReadPerMTok: 0.50, cacheWritePerMTok: 6.25, outputPerMTok: 30.00,
                   longContextThresholdTokens: 272_000,
                   inputAboveThresholdPerMTok: 10.00, cacheReadAboveThresholdPerMTok: 1.00, cacheWriteAboveThresholdPerMTok: 12.50, outputAboveThresholdPerMTok: 45.00,
                   history: [
                     { until: '2026-08-21T00:00:00Z', inputPerMTok: 5.00, cacheReadPerMTok: 0.50, cacheWritePerMTok: 6.25, outputPerMTok: 30.00,
                       longContextThresholdTokens: 272_000, inputAboveThresholdPerMTok: 10.00, cacheReadAboveThresholdPerMTok: 1.00, cacheWriteAboveThresholdPerMTok: 12.50, outputAboveThresholdPerMTok: 45.00 },
                     { until: '2026-12-01T00:00:00Z', inputPerMTok: 4.00, cacheReadPerMTok: 0.40, cacheWritePerMTok: 5.00, outputPerMTok: 20.00,
                       longContextThresholdTokens: 272_000, inputAboveThresholdPerMTok: 8.00, cacheReadAboveThresholdPerMTok: 0.80, cacheWriteAboveThresholdPerMTok: 10.00, outputAboveThresholdPerMTok: 30.00 },
                   ] },
  // gpt-5.6-sol-fast: OpenAI Fast mode (the old Priority tier), from its Fast mode price table; cache write (1.25x) and
  // long-context tier (2x input, 1.5x output) derived from the family's shape.
  'gpt-5.6-sol-fast': { inputPerMTok: 8.00, cacheReadPerMTok: 0.80, cacheWritePerMTok: 10.00, outputPerMTok: 40.00,
                        longContextThresholdTokens: 272_000,
                        inputAboveThresholdPerMTok: 16.00, cacheReadAboveThresholdPerMTok: 1.60, cacheWriteAboveThresholdPerMTok: 20.00, outputAboveThresholdPerMTok: 60.00 },
  // gpt-5.6-cyber: added 2026-08-26 — new on OpenAI's API pricing page.
  'gpt-5.6-cyber':       { inputPerMTok: 12.50, cacheReadPerMTok: 1.25,   cacheWritePerMTok: 15.625, outputPerMTok: 75.00 },
  // gpt-6-cyber: added 2026-11-08 — new on OpenAI's API pricing page (Cyber table), the GPT-6 successor to
  // gpt-5.6-cyber. Long-context tier added 2026-11-29 ($40.00/$4.00/$150.00 above 272K); its $50.00 cache
  // write added 2026-12-27, when the page first published one.
  'gpt-6-cyber':         { inputPerMTok: 20.00, cacheReadPerMTok: 2.00,   cacheWritePerMTok: 25.00, outputPerMTok: 100.00,
                           longContextThresholdTokens: 272_000,
                           inputAboveThresholdPerMTok: 40.00, cacheReadAboveThresholdPerMTok: 4.00, cacheWriteAboveThresholdPerMTok: 50.00, outputAboveThresholdPerMTok: 150.00 },
  // gpt-6.2-cyber: added 2026-12-27 — OpenAI's API pricing page (Specialized models), gpt-6-cyber's successor.
  'gpt-6.2-cyber':       { inputPerMTok: 40.00, cacheReadPerMTok: 2.00,   cacheWritePerMTok: 50.00, outputPerMTok: 200.00,
                           longContextThresholdTokens: 272_000,
                           inputAboveThresholdPerMTok: 80.00, cacheReadAboveThresholdPerMTok: 4.00, cacheWriteAboveThresholdPerMTok: 100.00, outputAboveThresholdPerMTok: 300.00 },
  // gpt-6-astra: added 2026-09-15 — new flagship, confirmed on Copilot's pricing page, OpenAI's own API pricing
  // page, and the Codex CLI credits page. Long-context surcharge above 272K (2x input/cache/cache-write, 1.5x output).
  'gpt-6-astra':         { inputPerMTok: 10.00, cacheReadPerMTok: 1.00,   cacheWritePerMTok: 12.50, outputPerMTok: 50.00,
                           longContextThresholdTokens: 272_000,
                           inputAboveThresholdPerMTok: 20.00, cacheReadAboveThresholdPerMTok: 2.00, cacheWriteAboveThresholdPerMTok: 25.00, outputAboveThresholdPerMTok: 75.00 },
  // gpt-6-astra-fast: OpenAI Fast mode (the old Priority tier), from its Fast mode price table; cache write (1.25x) and
  // long-context tier (2x input, 1.5x output) derived from the family's shape.
  'gpt-6-astra-fast': { inputPerMTok: 20.00, cacheReadPerMTok: 2.00, cacheWritePerMTok: 25.00, outputPerMTok: 100.00,
                        longContextThresholdTokens: 272_000,
                        inputAboveThresholdPerMTok: 40.00, cacheReadAboveThresholdPerMTok: 4.00, cacheWriteAboveThresholdPerMTok: 50.00, outputAboveThresholdPerMTok: 150.00 },
  // gpt-6-sol, gpt-6-luna: added 2026-09-28 — rest of the GPT-6 family alongside gpt-6-astra, three-way
  // cross-verified (Copilot's pricing page, OpenAI's own API pricing page, and the Codex CLI credits page:
  // Sol 50/5/250 credits, Luna 2.5/0.25/12.5 credits, both ÷25 matching the USD rates below exactly). Sol's
  // long-context threshold (272K) matches Astra/Terra/Sol-5.6; Luna's is 272K here too — unlike
  // gpt-5.6-luna's lower 200K threshold, independently confirmed by asking specifically about each model.
  'gpt-6-sol':           { inputPerMTok: 2.00,  cacheReadPerMTok: 0.20,   cacheWritePerMTok: 2.50, outputPerMTok: 10.00,
                           longContextThresholdTokens: 272_000,
                           inputAboveThresholdPerMTok: 4.00, cacheReadAboveThresholdPerMTok: 0.40, cacheWriteAboveThresholdPerMTok: 5.00, outputAboveThresholdPerMTok: 15.00 },
  // gpt-6-sol-fast: OpenAI Fast mode (the old Priority tier), from its Fast mode price table; cache write (1.25x) and
  // long-context tier (2x input, 1.5x output) derived from the family's shape.
  'gpt-6-sol-fast': { inputPerMTok: 4.00, cacheReadPerMTok: 0.40, cacheWritePerMTok: 5.00, outputPerMTok: 20.00,
                      longContextThresholdTokens: 272_000,
                      inputAboveThresholdPerMTok: 8.00, cacheReadAboveThresholdPerMTok: 0.80, cacheWriteAboveThresholdPerMTok: 10.00, outputAboveThresholdPerMTok: 30.00 },
  'gpt-6-luna':          { inputPerMTok: 0.10,  cacheReadPerMTok: 0.01,   cacheWritePerMTok: 0.125, outputPerMTok: 0.50,
                           longContextThresholdTokens: 272_000,
                           inputAboveThresholdPerMTok: 0.20, cacheReadAboveThresholdPerMTok: 0.02, cacheWriteAboveThresholdPerMTok: 0.25, outputAboveThresholdPerMTok: 0.75 },
  // gpt-6-luna-fast: OpenAI Fast mode (the old Priority tier), from its Fast mode price table; cache write (1.25x) and
  // long-context tier (2x input, 1.5x output) derived from the family's shape.
  'gpt-6-luna-fast': { inputPerMTok: 0.20, cacheReadPerMTok: 0.02, cacheWritePerMTok: 0.25, outputPerMTok: 1.00,
                       longContextThresholdTokens: 272_000,
                       inputAboveThresholdPerMTok: 0.40, cacheReadAboveThresholdPerMTok: 0.04, cacheWriteAboveThresholdPerMTok: 0.50, outputAboveThresholdPerMTok: 1.50 },
  // gpt-6.1-sol: added 2026-10-11 — three-way confirmed (Copilot's pricing page, OpenAI's own API pricing page,
  // and the Codex CLI credits page: 50/2.5/250 credits ÷25). Same rates as gpt-6-sol except the cache-read rate,
  // which is half (0.05x input rather than 0.1x).
  'gpt-6.1-sol':         { inputPerMTok: 2.00,  cacheReadPerMTok: 0.10,   cacheWritePerMTok: 2.50, outputPerMTok: 10.00,
                           longContextThresholdTokens: 272_000,
                           inputAboveThresholdPerMTok: 4.00, cacheReadAboveThresholdPerMTok: 0.20, cacheWriteAboveThresholdPerMTok: 5.00, outputAboveThresholdPerMTok: 15.00 },
  // gpt-6.1-sol-fast: OpenAI Fast mode (the old Priority tier), from its Fast mode price table; cache write (1.25x) and
  // long-context tier (2x input, 1.5x output) derived from the family's shape.
  'gpt-6.1-sol-fast': { inputPerMTok: 4.00, cacheReadPerMTok: 0.20, cacheWritePerMTok: 5.00, outputPerMTok: 20.00,
                        longContextThresholdTokens: 272_000,
                        inputAboveThresholdPerMTok: 8.00, cacheReadAboveThresholdPerMTok: 0.40, cacheWriteAboveThresholdPerMTok: 10.00, outputAboveThresholdPerMTok: 30.00 },
  // gpt-6.1-terra: added 2026-11-08 — three-way confirmed (Copilot's pricing page, OpenAI's own API pricing page,
  // and the Codex CLI credits page: 25/1.25/125 credits ÷25). Half of gpt-6.1-sol across the board, same shape:
  // cache-write 1.25x input, cache-read 0.05x input, long-context surcharge above 272K.
  'gpt-6.1-terra':       { inputPerMTok: 1.00,  cacheReadPerMTok: 0.05,   cacheWritePerMTok: 1.25, outputPerMTok: 5.00,
                           longContextThresholdTokens: 272_000,
                           inputAboveThresholdPerMTok: 2.00, cacheReadAboveThresholdPerMTok: 0.10, cacheWriteAboveThresholdPerMTok: 2.50, outputAboveThresholdPerMTok: 7.50 },
  // gpt-6.1-terra-fast: OpenAI Fast mode (the old Priority tier), from its Fast mode price table; cache write (1.25x) and
  // long-context tier (2x input, 1.5x output) derived from the family's shape.
  'gpt-6.1-terra-fast': { inputPerMTok: 2.00, cacheReadPerMTok: 0.10, cacheWritePerMTok: 2.50, outputPerMTok: 10.00,
                          longContextThresholdTokens: 272_000,
                          inputAboveThresholdPerMTok: 4.00, cacheReadAboveThresholdPerMTok: 0.20, cacheWriteAboveThresholdPerMTok: 5.00, outputAboveThresholdPerMTok: 15.00 },
  // gpt-6.2-astra, gpt-6.2-sol: added 2026-11-24 — three-way confirmed (Copilot, OpenAI's API page, Codex credits
  // 200/10/1000 and 50/2.5/250 ÷25). GPT-6.1 shape: cache-write 1.25x, cache-read 0.05x, surcharge above 272K.
  'gpt-6.2-astra':       { inputPerMTok: 8.00,  cacheReadPerMTok: 0.40,   cacheWritePerMTok: 10.00, outputPerMTok: 40.00,
                           longContextThresholdTokens: 272_000,
                           inputAboveThresholdPerMTok: 16.00, cacheReadAboveThresholdPerMTok: 0.80, cacheWriteAboveThresholdPerMTok: 20.00, outputAboveThresholdPerMTok: 60.00 },
  // gpt-6.2-astra-fast: OpenAI Fast mode (the old Priority tier), from its Fast mode price table; cache write (1.25x) and
  // long-context tier (2x input, 1.5x output) derived from the family's shape.
  'gpt-6.2-astra-fast': { inputPerMTok: 16.00, cacheReadPerMTok: 0.80, cacheWritePerMTok: 20.00, outputPerMTok: 80.00,
                          longContextThresholdTokens: 272_000,
                          inputAboveThresholdPerMTok: 32.00, cacheReadAboveThresholdPerMTok: 1.60, cacheWriteAboveThresholdPerMTok: 40.00, outputAboveThresholdPerMTok: 120.00 },
  'gpt-6.2-sol':         { inputPerMTok: 2.00,  cacheReadPerMTok: 0.10,   cacheWritePerMTok: 2.50, outputPerMTok: 10.00,
                           longContextThresholdTokens: 272_000,
                           inputAboveThresholdPerMTok: 4.00, cacheReadAboveThresholdPerMTok: 0.20, cacheWriteAboveThresholdPerMTok: 5.00, outputAboveThresholdPerMTok: 15.00 },
  // gpt-6.2-sol-fast: OpenAI Fast mode (the old Priority tier), from its Fast mode price table; cache write (1.25x) and
  // long-context tier (2x input, 1.5x output) derived from the family's shape.
  'gpt-6.2-sol-fast': { inputPerMTok: 4.00, cacheReadPerMTok: 0.20, cacheWritePerMTok: 5.00, outputPerMTok: 20.00,
                        longContextThresholdTokens: 272_000,
                        inputAboveThresholdPerMTok: 8.00, cacheReadAboveThresholdPerMTok: 0.40, cacheWriteAboveThresholdPerMTok: 10.00, outputAboveThresholdPerMTok: 30.00 },
  // gpt-6.3-astra: added 2026-12-27 — three-way confirmed (Copilot, OpenAI's API page, Codex credits 200/10/1000
  // ÷25). The same rate and shape as gpt-6.2-astra.
  'gpt-6.3-astra':       { inputPerMTok: 8.00,  cacheReadPerMTok: 0.40,   cacheWritePerMTok: 10.00, outputPerMTok: 40.00,
                           longContextThresholdTokens: 272_000,
                           inputAboveThresholdPerMTok: 16.00, cacheReadAboveThresholdPerMTok: 0.80, cacheWriteAboveThresholdPerMTok: 20.00, outputAboveThresholdPerMTok: 60.00 },
  // daybreak-blue, daybreak-red: added 2026-11-08, codenamed models listed only on the Codex CLI credits page.
  // The page says "Daybreak Blue uses GPT-5.6 Sol credit rates", so it moved with Sol on 2026-12-01: 125/12.5/750
  // credits ÷25 = $5.00/$0.50/$30.00 (was 100/10/500). Daybreak Red is 312.5/31.25/1875 = $12.50/$1.25/$75.00,
  // gpt-5.6-cyber's rate. Neither is on OpenAI's API pricing page or Copilot's, so the slugs are guessed from the
  // display names and the cache-write rates are derived at the family's usual 1.25x input rather than read off a
  // table. See PRICING_SOURCES.md.
  // daybreak-blue history: it follows GPT-5.6 Sol's credit rate, so it billed Sol's promotional
  // $4.00/$0.40/$20.00 until 2026-12-01.
  'daybreak-blue': { inputPerMTok: 5.00, cacheReadPerMTok: 0.50, cacheWritePerMTok: 6.25, outputPerMTok: 30.00,
                     history: [
                       { until: '2026-12-01T00:00:00Z', inputPerMTok: 4.00, cacheReadPerMTok: 0.40, cacheWritePerMTok: 5.00, outputPerMTok: 20.00 },
                     ] },
  'daybreak-red':        { inputPerMTok: 12.50, cacheReadPerMTok: 1.25,   cacheWritePerMTok: 15.625, outputPerMTok: 75.00 },
  // gpt-rosalind-research: added 2026-11-09 — now on the Codex CLI credits page (125/12.5/625 credits ÷25) and
  // OpenAI's API page at the same $5.00/$0.50/$25.00. No cache-write rate or long-context tier published.
  'gpt-rosalind-research': { inputPerMTok: 5.00, cacheReadPerMTok: 0.50, cacheWritePerMTok: 0, outputPerMTok: 25.00 },
  // gpt-rosalind-discovery: added 2026-11-24 — Codex credits page (GPT-5.5 Rosalind Discovery, 125/12.5/625 ÷25)
  // and OpenAI's API page agree on $5.00/$0.50/$25.00.
  'gpt-rosalind-discovery': { inputPerMTok: 5.00, cacheReadPerMTok: 0.50, cacheWritePerMTok: 0, outputPerMTok: 25.00 },
  // gpt-6-rosalind: added 2026-11-24 — Codex credits page (GPT-6 Rosalind Research, 250/25/1250 ÷25) and OpenAI's
  // API page agree; $12.50 cache write, GPT-6 long-context tier above 272K.
  'gpt-6-rosalind':      { inputPerMTok: 10.00, cacheReadPerMTok: 1.00,   cacheWritePerMTok: 12.50, outputPerMTok: 50.00,
                           longContextThresholdTokens: 272_000,
                           inputAboveThresholdPerMTok: 20.00, cacheReadAboveThresholdPerMTok: 2.00, cacheWriteAboveThresholdPerMTok: 25.00, outputAboveThresholdPerMTok: 75.00,
                           promoNote: 'OpenAI: promotional pricing, at least through Dec 31, 2026' },
  // gpt-4.1-nano, gpt-5-nano, gpt-5 (base): added 2026-08-26 — confirmed on OpenAI's general API pricing page, not
  // independently confirmed as reachable through Copilot specifically this pass.
  'gpt-4.1-nano':        { inputPerMTok: 0.10,  cacheReadPerMTok: 0.025,  cacheWritePerMTok: 0, outputPerMTok: 0.40 },
  'gpt-5-nano':          { inputPerMTok: 0.05,  cacheReadPerMTok: 0.005,  cacheWritePerMTok: 0, outputPerMTok: 0.40 },
  // gpt-5 (base): rate not independently re-confirmed this round; re-check next pass if it turns up in real telemetry.
  'gpt-5':               { inputPerMTok: 1.25,  cacheReadPerMTok: 0.125,  cacheWritePerMTok: 0, outputPerMTok: 10.00 },
  // gpt-5-fast: OpenAI Fast mode (the old Priority tier), from its Fast mode price table.
  'gpt-5-fast': { inputPerMTok: 2.50, cacheReadPerMTok: 0.25, cacheWritePerMTok: 0, outputPerMTok: 20.00 },
  // ── Codex-only models ──────────────────────────────────────────────────────────────────────────
  // codex-mini-latest: fine-tuned o4-mini; 75% cache discount (not the usual 90%); deprecated
  'codex-mini-latest':   { inputPerMTok: 1.50,  cacheReadPerMTok: 0.375,  cacheWritePerMTok: 0, outputPerMTok: 6.00 },
  // ── Anthropic ──────────────────────────────────────────────────────────────────────────────────
  // deprecated — for historical Claude Code sessions
  'claude-opus-4':         { inputPerMTok: 15.00, cacheReadPerMTok: 1.50, cacheWritePerMTok: 18.75, outputPerMTok: 75.00 },
  'claude-opus-4-1':       { inputPerMTok: 15.00, cacheReadPerMTok: 1.50, cacheWritePerMTok: 18.75, outputPerMTok: 75.00 },
  'claude-haiku-3-5':      { inputPerMTok:  0.80, cacheReadPerMTok: 0.08, cacheWritePerMTok:  1.00, outputPerMTok:  4.00 },
  // current
  'claude-haiku-4-5':      { inputPerMTok:  1.00, cacheReadPerMTok: 0.10, cacheWritePerMTok:  1.25, outputPerMTok:  5.00 },
  // claude-haiku-5-5: added 2026-10-11 — a call whose prompt is over 100,000 tokens is billed entirely at the
  // higher row of Anthropic's pricing page (see src/pricing.ts).
  'claude-haiku-5-5':      { inputPerMTok:  0.10, cacheReadPerMTok: 0.01, cacheWritePerMTok: 0.125, outputPerMTok:  0.50,
                             longContextThresholdTokens: 100_000,
                             inputAboveThresholdPerMTok: 0.50, cacheReadAboveThresholdPerMTok: 0.05, cacheWriteAboveThresholdPerMTok: 0.625, outputAboveThresholdPerMTok: 2.50 },
  'claude-sonnet-4':       { inputPerMTok:  3.00, cacheReadPerMTok: 0.30, cacheWritePerMTok:  3.75, outputPerMTok: 15.00,
                             longContextThresholdTokens: 200_000,
                             inputAboveThresholdPerMTok: 6.00, outputAboveThresholdPerMTok: 22.50, cacheReadAboveThresholdPerMTok: 0.60, cacheWriteAboveThresholdPerMTok: 7.50 },
  // claude-sonnet-4-5: the same 1M-context beta tier as claude-sonnet-4 (a request over 200K input tokens,
  // cache reads and writes included, billed whole at $6/$0.60/$7.50/$22.50). Anthropic's release notes
  // (February 2026) name both models; only a request sent while the beta ran can be over 200K.
  'claude-sonnet-4-5': { inputPerMTok: 3.00, cacheReadPerMTok: 0.30, cacheWritePerMTok: 3.75, outputPerMTok: 15.00,
                         longContextThresholdTokens: 200_000,
                         inputAboveThresholdPerMTok: 6.00, cacheReadAboveThresholdPerMTok: 0.60, cacheWriteAboveThresholdPerMTok: 7.50, outputAboveThresholdPerMTok: 22.50 },
  'claude-sonnet-4-6': { inputPerMTok: 3.00, cacheReadPerMTok: 0.30, cacheWritePerMTok: 3.75, outputPerMTok: 15.00,
                         history: [
                           { until: '2026-03-13T00:00:00Z', inputPerMTok: 3.00, cacheReadPerMTok: 0.30, cacheWritePerMTok: 3.75, outputPerMTok: 15.00,
                             longContextThresholdTokens: 200_000, inputAboveThresholdPerMTok: 6.00, cacheReadAboveThresholdPerMTok: 0.60, cacheWriteAboveThresholdPerMTok: 7.50, outputAboveThresholdPerMTok: 22.50 },
                         ] },
  // claude-sonnet-5: launched at introductory pricing ($2/$0.20/$2.50/$10) with a scheduled increase to
  // $3/$0.30/$3.75/$15 on 2026-09-01 — confirmed 2026-08-12 that increase has been cancelled and this rate is
  // now the permanent standard price. No date-driven change needed.
  'claude-sonnet-5':       { inputPerMTok:  2.00, cacheReadPerMTok: 0.20, cacheWritePerMTok:  2.50, outputPerMTok: 10.00 },
  'claude-opus-4-5':       { inputPerMTok:  5.00, cacheReadPerMTok: 0.50, cacheWritePerMTok:  6.25, outputPerMTok: 25.00 },
  // claude-opus-4-6, claude-sonnet-4-6 history: until the 1M window left beta on 2026-03-13 (Anthropic's
  // release notes), a request over 200K input tokens was billed whole at the long-context rate.
  'claude-opus-4-6': { inputPerMTok: 5.00, cacheReadPerMTok: 0.50, cacheWritePerMTok: 6.25, outputPerMTok: 25.00,
                       history: [
                         { until: '2026-03-13T00:00:00Z', inputPerMTok: 5.00, cacheReadPerMTok: 0.50, cacheWritePerMTok: 6.25, outputPerMTok: 25.00,
                           longContextThresholdTokens: 200_000, inputAboveThresholdPerMTok: 10.00, cacheReadAboveThresholdPerMTok: 1.00, cacheWriteAboveThresholdPerMTok: 12.50, outputAboveThresholdPerMTok: 37.50 },
                       ] },
  'claude-opus-4-7':       { inputPerMTok:  5.00, cacheReadPerMTok: 0.50, cacheWritePerMTok:  6.25, outputPerMTok: 25.00 },
  'claude-opus-4-8':       { inputPerMTok:  5.00, cacheReadPerMTok: 0.50, cacheWritePerMTok:  6.25, outputPerMTok: 25.00 },
  // claude-opus-5: added 2026-08-07, now GA per both Anthropic's and Copilot's pricing pages — same rate as Opus 4.8.
  'claude-opus-5':         { inputPerMTok:  5.00, cacheReadPerMTok: 0.50, cacheWritePerMTok:  6.25, outputPerMTok: 25.00 },
  // claude-opus-5-5: added 2026-09-28 — new, confirmed on both Anthropic's own pricing page and Copilot's model
  // list (matching exactly). Cheaper than Opus 5 despite the higher version number. Cache-hit rate is 0.05x
  // base input ($0.20/MTok) rather than the usual 0.1x — Anthropic's own stated exception, not a computed value.
  'claude-opus-5-5':       { inputPerMTok:  4.00, cacheReadPerMTok: 0.20, cacheWritePerMTok:  5.00, outputPerMTok: 20.00 },
  // claude-sonnet-5-5: added 2026-09-28. Same input/output/cache-write rate as Sonnet 5, but cache hits are
  // 0.05x base input ($0.10/MTok), like Opus 5.5 — corrected 2026-10-11 from $0.20 (Anthropic's pricing page,
  // footnote 2). No fast mode (only Opus 5.5/5/4.8 support it).
  // claude-sonnet-5-5 history: Anthropic's release notes date the cache-read cut ($0.20 to $0.10) 2026-10-07.
  'claude-sonnet-5-5': { inputPerMTok: 2.00, cacheReadPerMTok: 0.10, cacheWritePerMTok: 2.50, outputPerMTok: 10.00,
                         history: [
                           { until: '2026-10-07T00:00:00Z', inputPerMTok: 2.00, cacheReadPerMTok: 0.20, cacheWritePerMTok: 2.50, outputPerMTok: 10.00 },
                         ] },
  // claude-opus-5-6, claude-sonnet-5-6: added 2026-12-27 — Anthropic's page and Copilot's agree, at Opus 5.5's
  // and Sonnet 5.5's rates (0.05x cache hits). Sonnet 5.6 has no fast mode.
  'claude-opus-5-6':       { inputPerMTok:  4.00, cacheReadPerMTok: 0.20, cacheWritePerMTok:  5.00, outputPerMTok: 20.00 },
  'claude-sonnet-5-6':     { inputPerMTok:  2.00, cacheReadPerMTok: 0.10, cacheWritePerMTok:  2.50, outputPerMTok: 10.00 },
  // fast mode (/fast toggle in Claude Code) — model ID appended with -fast by logReader when usage.speed === 'fast'.
  // Opus 4.6 fast mode was removed 2026-06-29: requests run at standard speed/rates despite the -fast suffix.
  // claude-opus-4-6-fast history: fast mode billed $30/$150 (6x) until it was removed on 2026-06-29.
  'claude-opus-4-6-fast': { inputPerMTok: 5.00, cacheReadPerMTok: 0.50, cacheWritePerMTok: 6.25, outputPerMTok: 25.00,
                            history: [
                              { until: '2026-06-29T00:00:00Z', inputPerMTok: 30.00, cacheReadPerMTok: 3.00, cacheWritePerMTok: 37.50, outputPerMTok: 150.00 },
                            ] },
  // Opus 4.7 fast mode is confirmed removed as of this refresh (2026-08-07) — Anthropic's docs now state requests
  // with speed:"fast" return an error. Copilot's own pricing docs never listed a fast-mode row for it either.
  // Entry frozen for historical sessions only.
  'claude-opus-4-7-fast':  { inputPerMTok: 30.00, cacheReadPerMTok: 3.00, cacheWritePerMTok: 37.50, outputPerMTok: 150.00 },
  'claude-opus-4-8-fast':  { inputPerMTok: 10.00, cacheReadPerMTok: 1.00, cacheWritePerMTok: 12.50, outputPerMTok:  50.00 },
  // claude-opus-5-fast: added 2026-08-07 — Anthropic's fast-mode table lists Opus 5 and Opus 4.8 together at the
  // same rate; Copilot's own docs don't yet list a distinct fast-mode row for it, so the rate is carried over
  // from Opus 4.8's fast-mode entry as a best estimate.
  'claude-opus-5-fast':    { inputPerMTok: 10.00, cacheReadPerMTok: 1.00, cacheWritePerMTok: 12.50, outputPerMTok:  50.00 },
  // claude-opus-5-5-fast: added 2026-09-28 — Anthropic's fast-mode table gives Opus 5.5 its own row this time
  // (unlike Opus 5/4.8 sharing one): input $8, output $40. Cache write/read aren't listed directly for fast
  // mode, but the docs state caching multipliers "stack on top of fast mode pricing" — cache write here uses
  // the same 1.25x-of-base-input as every other model's 5-minute-cache convention in this file, and cache read
  // uses Opus 5.5's own stated 0.05x (not the usual 0.1x), both applied to the $8 fast-mode input.
  'claude-opus-5-5-fast':  { inputPerMTok:  8.00, cacheReadPerMTok: 0.40, cacheWritePerMTok: 10.00, outputPerMTok:  40.00 },
  // claude-opus-5-6-fast: added 2026-12-27 — fast-mode table $8/$40, cache derived as for claude-opus-5-5-fast.
  'claude-opus-5-6-fast':  { inputPerMTok:  8.00, cacheReadPerMTok: 0.40, cacheWritePerMTok: 10.00, outputPerMTok:  40.00 },
  'claude-fable-5':        { inputPerMTok: 10.00, cacheReadPerMTok: 1.00, cacheWritePerMTok: 12.50, outputPerMTok:  50.00 },  // not yet listed in Copilot billing docs
  'claude-mythos-5':       { inputPerMTok: 10.00, cacheReadPerMTok: 1.00, cacheWritePerMTok: 12.50, outputPerMTok:  50.00 },  // limited availability preview; not yet listed in Copilot billing docs
  // claude-fable-5-1 / claude-mythos-5-1: added 2026-09-01 — new on Anthropic's pricing page. Same as Fable 5
  // except cache reads are 0.025x base input ($0.25/MTok) instead of 0.1x ($1.00/MTok). Not in Copilot billing docs.
  'claude-fable-5-1':      { inputPerMTok: 10.00, cacheReadPerMTok: 0.25, cacheWritePerMTok: 12.50, outputPerMTok:  50.00 },
  'claude-mythos-5-1':     { inputPerMTok: 10.00, cacheReadPerMTok: 0.25, cacheWritePerMTok: 12.50, outputPerMTok:  50.00 },
  // claude-fable-5-2 / claude-mythos-5-2: added 2026-11-09 — new on Anthropic's pricing page, priced below 5.1.
  // Cache hits are 0.025x base input ($0.20/MTok), the same exception as 5.1. Not in Copilot billing docs.
  'claude-fable-5-2':      { inputPerMTok:  8.00, cacheReadPerMTok: 0.20, cacheWritePerMTok: 10.00, outputPerMTok:  40.00 },
  'claude-mythos-5-2':     { inputPerMTok:  8.00, cacheReadPerMTok: 0.20, cacheWritePerMTok: 10.00, outputPerMTok:  40.00 },
  // Fast mode for both: $16 input / $80 output on Anthropic's fast-mode table. Cache write/read derived as for
  // claude-opus-5-5-fast (1.25x and the models' own 0.025x of the $16 fast input) — not read off a table row.
  'claude-fable-5-2-fast': { inputPerMTok: 16.00, cacheReadPerMTok: 0.40, cacheWritePerMTok: 20.00, outputPerMTok:  80.00 },
  'claude-mythos-5-2-fast':{ inputPerMTok: 16.00, cacheReadPerMTok: 0.40, cacheWritePerMTok: 20.00, outputPerMTok:  80.00 },
  // ── Google ─────────────────────────────────────────────────────────────────────────────────────
  // gemini-2.5-pro: long-context tier added 2026-11-08 from Google's own pricing page ($2.50/$0.25/$15.00 over
  // 200K). Deprecated — Google routes it to gemini-3.8-flash from 2026-12-01.
  // gemini-2.5-pro from 2026-12-01: Google routes every request to gemini-3.8-flash and bills it at that
  // model's rate, so the current fields mirror gemini-3.8-flash (keep the two in step) and the history
  // keeps the $1.25/$0.125/$10.00 price, with its 200K tier, for earlier requests.
  'gemini-2.5-pro': { inputPerMTok: 0.75, cacheReadPerMTok: 0.075, cacheWritePerMTok: 0, outputPerMTok: 3.75,
                      history: [
                        { until: '2026-12-01T00:00:00Z', inputPerMTok: 1.25, cacheReadPerMTok: 0.125, cacheWritePerMTok: 0, outputPerMTok: 10.00,
                          longContextThresholdTokens: 200_000, inputAboveThresholdPerMTok: 2.50, cacheReadAboveThresholdPerMTok: 0.25, outputAboveThresholdPerMTok: 15.00 },
                      ] },
  'gemini-3-flash':   { inputPerMTok: 0.50, cacheReadPerMTok: 0.05,  cacheWritePerMTok: 0, outputPerMTok: 3.00 },
  // gemini-3-flash-preview, gemini-3.1-pro-preview: added 2026-11-08 — the ids Google's own pricing page uses.
  // normalizeCostKey strips a trailing date suffix only, not "-preview", so a session reporting Google's id
  // missed the un-suffixed key and showed ~$? . Same rates by definition; keep each pair in step.
  'gemini-3-flash-preview': { inputPerMTok: 0.50, cacheReadPerMTok: 0.05, cacheWritePerMTok: 0, outputPerMTok: 3.00 },
  // gemini-3-pro: Google prices Gemini 3 Pro like 3.1 Pro, $4.00/$0.40/$18.00 for a prompt over 200K.
  'gemini-3-pro': { inputPerMTok: 2.00, cacheReadPerMTok: 0.20, cacheWritePerMTok: 0, outputPerMTok: 12.00,
                    longContextThresholdTokens: 200_000,
                    inputAboveThresholdPerMTok: 4.00, cacheReadAboveThresholdPerMTok: 0.40, outputAboveThresholdPerMTok: 18.00 },
  'gemini-3.1-pro-preview': { inputPerMTok: 2.00, cacheReadPerMTok: 0.20, cacheWritePerMTok: 0, outputPerMTok: 12.00,
                        longContextThresholdTokens: 200_000,
                        inputAboveThresholdPerMTok: 4.00, cacheReadAboveThresholdPerMTok: 0.40, outputAboveThresholdPerMTok: 18.00 },
  'gemini-3.1-pro':   { inputPerMTok: 2.00, cacheReadPerMTok: 0.20,  cacheWritePerMTok: 0, outputPerMTok: 12.00,
                        longContextThresholdTokens: 200_000,
                        inputAboveThresholdPerMTok: 4.00, cacheReadAboveThresholdPerMTok: 0.40, outputAboveThresholdPerMTok: 18.00 },
  'gemini-3.5-flash': { inputPerMTok: 1.50, cacheReadPerMTok: 0.15,  cacheWritePerMTok: 0, outputPerMTok: 9.00 },
  // gemini-3.6-flash: corrected 2026-08-26 from $1.50/$0.15/$7.50 to the promotional $0.75/$0.075/$3.75.
  // Confirmed first-party 2026-11-08: Google's own page gives the exact post-promo rate and date.
  'gemini-3.6-flash': { inputPerMTok: 0.75, cacheReadPerMTok: 0.075, cacheWritePerMTok: 0, outputPerMTok: 3.75,
                        promoNote: 'Google: $0.75/$0.075/$3.75 through Dec 31, 2026; $1.50/$0.15/$7.50 from Jan 1, 2027' },
  // gemini-3.7-flash: added 2026-08-26 from Copilot's page. It is on neither Copilot's nor Google's page as of
  // 2026-11-08, so its rate is unconfirmed and the note stays Copilot's wording — don't attribute it to Google.
  'gemini-3.7-flash': { inputPerMTok: 0.75, cacheReadPerMTok: 0.075, cacheWritePerMTok: 0, outputPerMTok: 3.75,
                        promoNote: 'Copilot: promotional pricing through Dec 31, 2026 (unconfirmed since)' },
  // gemini-3.8-flash: added 2026-09-15 — new on the Copilot pricing page, same promotional rate and end date as
  // 3.6/3.7-flash above.
  'gemini-3.8-flash': { inputPerMTok: 0.75, cacheReadPerMTok: 0.075, cacheWritePerMTok: 0, outputPerMTok: 3.75,
                        promoNote: 'Google: $0.75/$0.075/$3.75 through Dec 31, 2026; $1.50/$0.15/$7.50 from Jan 1, 2027' },
  // gemini-4-argon, gemini-4-carbon: added 2026-11-08 and 2026-11-24. Google's promotional $2.00/$0.10/$10.00
  // ended on 2026-11-30, as its page had said; both are $4.00/$0.20/$20.00 from 2026-12-01 (Google's page,
  // Copilot's and OpenCode Zen all agree). Argon is deprecated: from 2026-12-15 Google routes its requests to
  // gemini-4-carbon at Carbon's rate, which is the same, so traces that still report argon stay correct.
  // gemini-4-argon, gemini-4-carbon history: Google's promotional $2.00/$0.10/$10.00 until 2026-11-30.
  'gemini-4-argon': { inputPerMTok: 4.00, cacheReadPerMTok: 0.20, cacheWritePerMTok: 0, outputPerMTok: 20.00,
                      history: [
                        { until: '2026-12-01T00:00:00Z', inputPerMTok: 2.00, cacheReadPerMTok: 0.10, cacheWritePerMTok: 0, outputPerMTok: 10.00 },
                      ] },
  'gemini-4-carbon': { inputPerMTok: 4.00, cacheReadPerMTok: 0.20, cacheWritePerMTok: 0, outputPerMTok: 20.00,
                       history: [
                         { until: '2026-12-01T00:00:00Z', inputPerMTok: 2.00, cacheReadPerMTok: 0.10, cacheWritePerMTok: 0, outputPerMTok: 10.00 },
                       ] },
  // gemini-4-hydrogen, gemini-4-neon: added 2026-11-24 — Google's page and Copilot's agree; no promotion or tier.
  'gemini-4-hydrogen': { inputPerMTok: 1.50, cacheReadPerMTok: 0.075, cacheWritePerMTok: 0, outputPerMTok: 7.50 },
  'gemini-4-neon':    { inputPerMTok: 3.00, cacheReadPerMTok: 0.15,  cacheWritePerMTok: 0, outputPerMTok: 15.00 },
  // gemini-helium: added 2026-12-27 — Google's page and Copilot's agree, at Hydrogen's rate.
  'gemini-helium':    { inputPerMTok: 1.50, cacheReadPerMTok: 0.075, cacheWritePerMTok: 0, outputPerMTok: 7.50 },
  // ── Fine-tuned ─────────────────────────────────────────────────────────────────────────────────
  // raptor-mini: no longer included/$0 as of 2026-07-19 — now billed at the same standard rate as gpt-5-mini.
  'raptor-mini': { inputPerMTok: 0.25, cacheReadPerMTok: 0.025, cacheWritePerMTok: 0, outputPerMTok: 2.00 },
  'goldeneye':   { inputPerMTok: 1.25, cacheReadPerMTok: 0.125, cacheWritePerMTok: 0, outputPerMTok: 10.00 },
  // ── Other third-party (new to Copilot marketplace as of 2026-07-19) ───────────────────────────────
  'mai-code-1-flash': { inputPerMTok: 0.75, cacheReadPerMTok: 0.075, cacheWritePerMTok: 0, outputPerMTok: 4.50 },
  // mai-code-1.1-flash: added 2026-08-12 — new on the Copilot pricing page this refresh.
  'mai-code-1.1-flash': { inputPerMTok: 0.20, cacheReadPerMTok: 0.02,  cacheWritePerMTok: 0, outputPerMTok: 1.20 },
  // mai-code-2, mai-code-2-flash: added 2026-11-24 — new on the Copilot pricing page; promotional until 2027-05-17.
  'mai-code-2':       { inputPerMTok: 0.50, cacheReadPerMTok: 0.025, cacheWritePerMTok: 0, outputPerMTok: 2.50,
                        promoNote: 'Copilot: promotional pricing until May 17, 2027; $1.00/$0.05/$5.00 after' },
  'mai-code-2-flash': { inputPerMTok: 0.05, cacheReadPerMTok: 0.005, cacheWritePerMTok: 0, outputPerMTok: 0.25,
                        promoNote: 'Copilot: promotional pricing until May 17, 2027; $0.10/$0.01/$0.50 after' },
  'kimi-k2.7-code':   { inputPerMTok: 0.95, cacheReadPerMTok: 0.19,  cacheWritePerMTok: 0, outputPerMTok: 4.00 },
  // ── Other third-party (new to Copilot marketplace as of 2026-08-07) ───────────────────────────────
  // Exact telemetry model-ID slug unconfirmed (guessed from
  // the Copilot docs display name, matching the existing naming convention) — a wrong guess fails safe (falls
  // back to ~$? rather than mis-pricing), same risk tolerance as the OpenCode Zen free-model gaps below.
  'grok-4.5':         { inputPerMTok: 2.00, cacheReadPerMTok: 0.50,  cacheWritePerMTok: 0, outputPerMTok: 6.00,
                        longContextThresholdTokens: 200_000,
                        inputAboveThresholdPerMTok: 4.00, cacheReadAboveThresholdPerMTok: 1.00, outputAboveThresholdPerMTok: 12.00 },
  // grok-4.6: added 2026-08-26 — new on the Copilot pricing page, same rate as grok-4.5.
  'grok-4.6':         { inputPerMTok: 2.00, cacheReadPerMTok: 0.50,  cacheWritePerMTok: 0, outputPerMTok: 6.00,
                        longContextThresholdTokens: 200_000,
                        inputAboveThresholdPerMTok: 4.00, cacheReadAboveThresholdPerMTok: 1.00, outputAboveThresholdPerMTok: 12.00 },
  // grok-4.7: added 2026-10-11 — new on the Copilot pricing page, same rate as grok-4.5/4.6.
  'grok-4.7':         { inputPerMTok: 2.00, cacheReadPerMTok: 0.50,  cacheWritePerMTok: 0, outputPerMTok: 6.00,
                        longContextThresholdTokens: 200_000,
                        inputAboveThresholdPerMTok: 4.00, cacheReadAboveThresholdPerMTok: 1.00, outputAboveThresholdPerMTok: 12.00 },
  'kimi-k3':          { inputPerMTok: 3.00, cacheReadPerMTok: 0.30,  cacheWritePerMTok: 0, outputPerMTok: 15.00 },
  // kimi-k3.1-pro: added 2026-12-27 — Copilot's pricing page; slug from OpenCode Zen's endpoints table.
  'kimi-k3.1-pro':    { inputPerMTok: 2.00, cacheReadPerMTok: 0.20,  cacheWritePerMTok: 0, outputPerMTok: 10.00 },
  // ── OpenCode Zen  https://opencode.ai/docs/zen/ ────────────────────────────
  // big-pickle: OpenCode's stealth model, free during limited evaluation period.
  'big-pickle':  { inputPerMTok: 0,    cacheReadPerMTok: 0,     cacheWritePerMTok: 0, outputPerMTok: 0 },
  // Free Zen-exclusive models, added 2026-08-12 — model ID slugs confirmed from the Zen docs (previously withheld
  // pending confirmation; see PRICING_SOURCES.md). All free during their "limited time" evaluation period, same
  // caveat as big-pickle.
  'deepseek-v4-flash-free':     { inputPerMTok: 0, cacheReadPerMTok: 0, cacheWritePerMTok: 0, outputPerMTok: 0 },
  'mimo-v2.5-free':              { inputPerMTok: 0, cacheReadPerMTok: 0, cacheWritePerMTok: 0, outputPerMTok: 0 },
  'hy3-free':                    { inputPerMTok: 0, cacheReadPerMTok: 0, cacheWritePerMTok: 0, outputPerMTok: 0 },
  'laguna-s-2.1-free':           { inputPerMTok: 0, cacheReadPerMTok: 0, cacheWritePerMTok: 0, outputPerMTok: 0 },
  'ling-3.0-tiny-free':          { inputPerMTok: 0, cacheReadPerMTok: 0, cacheWritePerMTok: 0, outputPerMTok: 0 },
  'nemotron-3-ultra-free':       { inputPerMTok: 0, cacheReadPerMTok: 0, cacheWritePerMTok: 0, outputPerMTok: 0 },
  'nemotron-3.5-lightning-free': { inputPerMTok: 0, cacheReadPerMTok: 0, cacheWritePerMTok: 0, outputPerMTok: 0 },
  // Added 2026-09-01 from the Zen docs. muse-spark-1.2-contributor-free's slug (flagged unconfirmed last refresh)
  // is now confirmed. ling-3.0-flash-fin-free is new; ling-3.0-tiny-free (kept) is no longer on the page — likely
  // renamed to it, left in place since it's $0 either way (see PRICING_SOURCES.md).
  'ling-3.0-flash-fin-free':     { inputPerMTok: 0, cacheReadPerMTok: 0, cacheWritePerMTok: 0, outputPerMTok: 0 },
  'muse-spark-1.2-contributor-free': { inputPerMTok: 0, cacheReadPerMTok: 0, cacheWritePerMTok: 0, outputPerMTok: 0 },
  // muse-spark-1.3-contributor-free: added 2026-09-15 — 1.2 is gone from the Zen docs, replaced by this; both
  // keys kept (same pattern as ling-3.0-tiny-free/-flash-fin-free above) since it's $0 either way.
  'muse-spark-1.3-contributor-free': { inputPerMTok: 0, cacheReadPerMTok: 0, cacheWritePerMTok: 0, outputPerMTok: 0 },
  // Added 2026-09-28 — new free/evaluation models on the Zen docs this pass. Slugs guessed from display name
  // (same risk-tolerance as prior additions — a wrong guess just falls back to ~$? rather than mis-pricing).
  'space-bunny-free':            { inputPerMTok: 0, cacheReadPerMTok: 0, cacheWritePerMTok: 0, outputPerMTok: 0 },
  'longcat-2.5-preview-free':    { inputPerMTok: 0, cacheReadPerMTok: 0, cacheWritePerMTok: 0, outputPerMTok: 0 },
  'mimo-v2.6-flash-free':        { inputPerMTok: 0, cacheReadPerMTok: 0, cacheWritePerMTok: 0, outputPerMTok: 0 },
  'jev-1.13-free':               { inputPerMTok: 0, cacheReadPerMTok: 0, cacheWritePerMTok: 0, outputPerMTok: 0 },
  // Added 2026-10-11 — new free/evaluation models on the Zen docs this pass; slugs guessed from the display name
  // (a wrong guess falls back to ~$? rather than mis-pricing). ling-3.1-flash-free supersedes ling-3.0-*-free.
  'exo-free':                    { inputPerMTok: 0, cacheReadPerMTok: 0, cacheWritePerMTok: 0, outputPerMTok: 0 },
  'step-5-preview-free':         { inputPerMTok: 0, cacheReadPerMTok: 0, cacheWritePerMTok: 0, outputPerMTok: 0 },
  'ling-3.1-flash-free':         { inputPerMTok: 0, cacheReadPerMTok: 0, cacheWritePerMTok: 0, outputPerMTok: 0 },
  // Added 2026-11-08 — new free models on the Zen docs this pass. Slugs confirmed from the page itself this time
  // (it lists each model's ID alongside the display name) rather than guessed. Twelve older free slugs dropped off
  // the page this pass and are all kept — $0 either way (see PRICING_SOURCES.md).
  'iceman-free':                 { inputPerMTok: 0, cacheReadPerMTok: 0, cacheWritePerMTok: 0, outputPerMTok: 0 },
  'inkling-2-small-free':        { inputPerMTok: 0, cacheReadPerMTok: 0, cacheWritePerMTok: 0, outputPerMTok: 0 },
  'crouton-alpha-free':          { inputPerMTok: 0, cacheReadPerMTok: 0, cacheWritePerMTok: 0, outputPerMTok: 0 },
  'glm-5.3-flash-free':          { inputPerMTok: 0, cacheReadPerMTok: 0, cacheWritePerMTok: 0, outputPerMTok: 0 },
  'deepseek-v4.1-flash-free':    { inputPerMTok: 0, cacheReadPerMTok: 0, cacheWritePerMTok: 0, outputPerMTok: 0 },
  'beam-free':                   { inputPerMTok: 0, cacheReadPerMTok: 0, cacheWritePerMTok: 0, outputPerMTok: 0 },
  'flint-40b-free':              { inputPerMTok: 0, cacheReadPerMTok: 0, cacheWritePerMTok: 0, outputPerMTok: 0 },
  'nemotron-3.5-super-vl-free':  { inputPerMTok: 0, cacheReadPerMTok: 0, cacheWritePerMTok: 0, outputPerMTok: 0 },
  // longcat-2.5-free: added 2026-11-09 — slug confirmed from the Zen page. Likely the GA successor of
  // longcat-2.5-preview-free (kept, $0 either way).
  'longcat-2.5-free':            { inputPerMTok: 0, cacheReadPerMTok: 0, cacheWritePerMTok: 0, outputPerMTok: 0 },
  // tidepool-alpha-free, hy4-flash-free: added 2026-11-24 — slugs confirmed from the Zen page.
  'tidepool-alpha-free':         { inputPerMTok: 0, cacheReadPerMTok: 0, cacheWritePerMTok: 0, outputPerMTok: 0 },
  'hy4-flash-free':              { inputPerMTok: 0, cacheReadPerMTok: 0, cacheWritePerMTok: 0, outputPerMTok: 0 },
  // seaglass-alpha-free: added 2026-11-29, slug confirmed from the Zen page.
  'seaglass-alpha-free':         { inputPerMTok: 0, cacheReadPerMTok: 0, cacheWritePerMTok: 0, outputPerMTok: 0 },
  // muse-ember-1.1-free, flint-v1.1-free, subq-savant-1.4-free: added 2026-12-09, slugs confirmed from the Zen
  // page's model endpoints table (Flint's id really is `flint-v1.1-free`).
  'muse-ember-1.1-free':         { inputPerMTok: 0, cacheReadPerMTok: 0, cacheWritePerMTok: 0, outputPerMTok: 0 },
  'flint-v1.1-free':             { inputPerMTok: 0, cacheReadPerMTok: 0, cacheWritePerMTok: 0, outputPerMTok: 0 },
  'subq-savant-1.4-free':        { inputPerMTok: 0, cacheReadPerMTok: 0, cacheWritePerMTok: 0, outputPerMTok: 0 },
}

// ── UI display grouping ──────────────────────────────────────────────────────────
// Purely presentational metadata for the Pricing page (tabs/Pricing.tsx) — groups
// RATES entries by vendor (mirroring the section comments above), with the sources
// each group was last checked against. Doesn't affect cost calculation at all;
// PRICING_SOURCES.md's refresh runbook covers keeping this in sync alongside RATES.
export interface PricingSection {
  label: string
  verified: string  // YYYY-MM-DD
  sources: { label: string; url: string }[]
  modelKeys: string[]
}

export const PRICING_SECTIONS: PricingSection[] = [
  {
    label: 'OpenAI (GPT / Codex family)',
    verified: '2026-12-27',
    sources: [
      { label: 'Copilot model pricing', url: 'https://docs.github.com/en/copilot/reference/copilot-billing/models-and-pricing' },
      { label: 'OpenAI API pricing', url: 'https://developers.openai.com/api/docs/pricing' },
      { label: 'Codex CLI pricing', url: 'https://learn.chatgpt.com/docs/pricing' },
      { label: 'OpenAI Fast mode pricing', url: 'https://openai.com/api-fast-mode/' },
    ],
    modelKeys: [
      'gpt-4.1', 'gpt-4.1-mini', 'gpt-4.1-nano', 'gpt-5', 'gpt-5-nano', 'gpt-5-mini', 'gpt-4o', 'gpt-4o-mini',
      'gpt-5.1', 'gpt-5.1-codex', 'gpt-5.1-codex-mini', 'gpt-5.1-codex-max',
      'gpt-5.2', 'gpt-5.2-codex', 'gpt-5.3-codex', 'gpt-5.4', 'gpt-5.4-mini', 'gpt-5.4-nano',
      'gpt-5.5', 'gpt-5.6-luna', 'gpt-5.6-terra', 'gpt-5.6-sol', 'gpt-5.6-cyber',
      'gpt-6-astra', 'gpt-6-sol', 'gpt-6-luna', 'gpt-6-cyber', 'gpt-6.1-sol', 'gpt-6.1-terra',
      'gpt-6.2-astra', 'gpt-6.2-sol', 'gpt-6.2-cyber', 'gpt-6.3-astra', 'daybreak-blue', 'daybreak-red', 'gpt-rosalind-research',
      'gpt-rosalind-discovery', 'gpt-6-rosalind', 'codex-mini-latest',
      'gpt-5-fast', 'gpt-5-mini-fast', 'gpt-5.1-fast', 'gpt-5.1-codex-fast', 'gpt-5.2-fast', 'gpt-5.3-codex-fast',
      'gpt-5.4-fast', 'gpt-5.4-mini-fast', 'gpt-5.5-fast', 'gpt-5.6-luna-fast', 'gpt-5.6-terra-fast', 'gpt-5.6-sol-fast',
      'gpt-6-astra-fast', 'gpt-6-sol-fast', 'gpt-6-luna-fast', 'gpt-6.1-sol-fast', 'gpt-6.1-terra-fast',
      'gpt-6.2-astra-fast', 'gpt-6.2-sol-fast',
    ],
  },
  {
    label: 'Anthropic (Claude)',
    verified: '2026-12-27',
    sources: [
      { label: 'Anthropic API pricing', url: 'https://platform.claude.com/docs/en/about-claude/pricing' },
      { label: 'Copilot model pricing', url: 'https://docs.github.com/en/copilot/reference/copilot-billing/models-and-pricing' },
    ],
    modelKeys: [
      'claude-opus-4', 'claude-opus-4-1', 'claude-haiku-3-5', 'claude-haiku-4-5', 'claude-haiku-5-5',
      'claude-sonnet-4', 'claude-sonnet-4-5', 'claude-sonnet-4-6', 'claude-sonnet-5', 'claude-sonnet-5-5', 'claude-sonnet-5-6',
      'claude-opus-4-5', 'claude-opus-4-6', 'claude-opus-4-7', 'claude-opus-4-8', 'claude-opus-5', 'claude-opus-5-5', 'claude-opus-5-6',
      'claude-opus-4-6-fast', 'claude-opus-4-7-fast', 'claude-opus-4-8-fast', 'claude-opus-5-fast', 'claude-opus-5-5-fast', 'claude-opus-5-6-fast',
      'claude-fable-5', 'claude-mythos-5', 'claude-fable-5-1', 'claude-mythos-5-1',
      'claude-fable-5-2', 'claude-mythos-5-2', 'claude-fable-5-2-fast', 'claude-mythos-5-2-fast',
    ],
  },
  {
    label: 'Google (Gemini)',
    verified: '2026-12-27',
    sources: [
      { label: 'Google Gemini API pricing', url: 'https://aistudio.google.com/docs/pricing' },
      { label: 'Copilot model pricing', url: 'https://docs.github.com/en/copilot/reference/copilot-billing/models-and-pricing' },
    ],
    modelKeys: [
      'gemini-2.5-pro', 'gemini-3-flash', 'gemini-3-flash-preview', 'gemini-3-pro',
      'gemini-3.1-pro', 'gemini-3.1-pro-preview', 'gemini-3.5-flash', 'gemini-3.6-flash',
      'gemini-3.7-flash', 'gemini-3.8-flash', 'gemini-4-argon', 'gemini-4-carbon',
      'gemini-4-hydrogen', 'gemini-4-neon', 'gemini-helium',
    ],
  },
  {
    label: 'Fine-tuned & other Copilot-marketplace models',
    verified: '2026-12-27',
    sources: [
      { label: 'Copilot model pricing', url: 'https://docs.github.com/en/copilot/reference/copilot-billing/models-and-pricing' },
    ],
    modelKeys: ['raptor-mini', 'goldeneye', 'mai-code-1-flash', 'mai-code-1.1-flash', 'mai-code-2', 'mai-code-2-flash', 'kimi-k2.7-code', 'grok-4.5', 'grok-4.6', 'grok-4.7', 'kimi-k3', 'kimi-k3.1-pro'],
  },
  {
    label: 'OpenCode Zen (free evaluation models)',
    verified: '2026-12-27',
    sources: [
      { label: 'OpenCode Zen docs', url: 'https://opencode.ai/docs/zen/' },
    ],
    modelKeys: [
      'big-pickle', 'deepseek-v4-flash-free', 'mimo-v2.5-free', 'hy3-free',
      'laguna-s-2.1-free', 'ling-3.0-tiny-free', 'ling-3.0-flash-fin-free', 'nemotron-3-ultra-free',
      'nemotron-3.5-lightning-free', 'muse-spark-1.2-contributor-free', 'muse-spark-1.3-contributor-free',
      'space-bunny-free', 'longcat-2.5-preview-free', 'mimo-v2.6-flash-free', 'jev-1.13-free',
      'exo-free', 'step-5-preview-free', 'ling-3.1-flash-free',
      'iceman-free', 'inkling-2-small-free', 'crouton-alpha-free', 'glm-5.3-flash-free',
      'deepseek-v4.1-flash-free', 'beam-free', 'flint-40b-free', 'nemotron-3.5-super-vl-free',
      'longcat-2.5-free', 'tidepool-alpha-free', 'hy4-flash-free', 'seaglass-alpha-free',
      'muse-ember-1.1-free', 'flint-v1.1-free', 'subq-savant-1.4-free',
    ],
  },
]

// Antigravity (agy) names a Gemini model with the reasoning effort the user picked — an effort
// suffix (`gemini-3.7-flash-high`) or, as a display label, a parenthesized one (`Gemini 3.7 Flash
// (High)`) — and its response metadata can carry the serving canary `-exp-b`. Google prices a model
// the same at every effort level, so for a Gemini id both are dropped before lookup. Only these
// exact suffixes: a generic `-exp` names a model of its own (`gemini-2.0-flash-exp`). Kept in sync
// with src/pricing.ts.
function stripGeminiVariant(lowerId: string): string {
  if (!lowerId.startsWith('gemini')) return lowerId
  return lowerId
    .replace(/\s*\((low|medium|high)\)$/, '')
    .replace(/-exp-b$/, '')
    .replace(/-(low|medium|high)$/, '')
}

// Normalizes a model ID to the key used for rate lookup. Vendors and telemetry sources disagree on
// whether a minor version is punctuated with a dot or a hyphen: Copilot VS Code emits
// `claude-opus-4.8` while this table keys that model `claude-opus-4-8`; OpenAI IDs like `gpt-5.4`
// run the other way. Collapsing `.`, whitespace, and `_` to `-` — applied to BOTH the incoming ID
// and every RATES key (see RATES_BY_COST_KEY) — makes the two representations meet. Lookup only;
// the raw model ID is still what gets stored and displayed. Kept in sync with src/pricing.ts. See GH #231.
export function normalizeCostKey(modelId: string): string {
  return stripGeminiVariant(modelId
    .toLowerCase()
    .replace(/-\d{4}-\d{2}-\d{2}$/, '')  // strip date suffix e.g. -2025-04-14
    .replace(/-\d{8}$/, '')               // strip YYYYMMDD suffix e.g. -20260501
    .trim())
    .replace(/[.\s_]+/g, '-')
}

// RATES re-keyed by normalizeCostKey, built once at module load. If two distinct RATES keys
// collapse to the same cost key with *different* rates, that's a table-authoring mistake that would
// otherwise let one silently shadow the other — fail loudly instead.
const RATES_BY_COST_KEY: Map<string, ModelRates> = (() => {
  const map = new Map<string, ModelRates>()
  for (const [modelId, rates] of Object.entries(RATES)) {
    const key = normalizeCostKey(modelId)
    const existing = map.get(key)
    if (existing && JSON.stringify(existing) !== JSON.stringify(rates)) {
      throw new Error(
        `pricing: RATES key "${modelId}" collapses to cost key "${key}", which another key ` +
        `already maps to with different rates; rename one so they don't collide under normalizeCostKey`,
      )
    }
    map.set(key, rates)
  }
  return map
})()

// normalizeCostKey runs three regexes, and pricing a session list looks up the same handful of
// model IDs over and over (every card, every timeline LLM entry) — memoize it. Capped, since model
// IDs come from telemetry rather than a fixed list.
const costKeyCache = new Map<string, string>()
function cachedCostKey(modelId: string): string {
  let key = costKeyCache.get(modelId)
  if (key === undefined) {
    if (costKeyCache.size >= 1000) costKeyCache.clear()
    key = normalizeCostKey(modelId)
    costKeyCache.set(modelId, key)
  }
  return key
}

// Exact match only, after normalization — no prefix-matching fallback. A previous
// version fell back to substring-prefix matching ("versioned or aliased model IDs"),
// but that let an unrecognized *newer* model silently inherit an unrelated *older*
// model's rate whenever the new ID happened to start with an existing key (e.g. a
// hypothetical claude-opus-4-9 would have matched the deprecated claude-opus-4 entry
// and been priced at its stale rate instead of showing as unknown). Showing ~$? for
// a genuinely unrecognized model and prompting a RATES addition is the intended
// failure mode elsewhere in this file — a confidently wrong number is worse than a
// visible gap. Kept in sync with the same fix in src/pricing.ts.
//
// `atMs` (epoch ms) picks the rate in force at that instant (ratesAt); without it, the current rate.
export function lookupRates(modelId: string, atMs?: number): ModelRates | null {
  if (!modelId) return null
  const rates = RATES_BY_COST_KEY.get(cachedCostKey(modelId))
  return rates ? ratesAt(rates, atMs) : null
}

// ── Cost math ────────────────────────────────────────────────────────────────────────────────────
// Everything from here to the end of this file is a byte-for-byte copy of the same block in
// src/pricing.ts (from longContextRates through calcSessionCostUsd) — this bundle can't import that file
// (media/tsconfig.json's rootDir, see signalFormulas.ts for the same constraint), so both carry it
// and src/test/media/pricing.test.ts fails if the two copies drift. Edit both together.
// Long-context tier: the rates a call is billed at once its prompt is over the model's threshold.
// Every vendor that publishes such a tier prices the WHOLE request at the higher rates — input,
// cache reads, cache writes and output — not just the tokens past the threshold, and decides it on
// the call's whole prompt (uncached input + cache reads + cache writes); output never counts
// toward the threshold:
//   - Anthropic: "A request's prompt length counts all of its input tokens, including cache reads
//     and cache writes. Each request is priced on its own: a request over the threshold pays the
//     higher prices even when part of its prompt is a cache hit" (Claude Haiku 5.5, > 100K; the
//     same rule Claude Sonnet 4's 1M-context beta used above 200K input tokens) —
//     https://platform.claude.com/docs/en/about-claude/pricing#long-context-pricing
//   - OpenAI: "prompts with >272K input tokens are priced at 2x input and 1.5x output for the full
//     session" (cached input is part of input tokens) —
//     https://developers.openai.com/api/docs/models/gpt-5.5
//   - Google: Gemini Pro "prompts > 200k tokens" rows price the request's input, output and context
//     caching at the higher rate (cached tokens are part of the prompt) —
//     https://ai.google.dev/gemini-api/docs/pricing
// A missing per-category above-threshold rate (e.g. cache write on a model with no cache-write
// pricing) keeps that category's flat rate. Threshold defaults to 200K if the above-threshold rates
// are set without one (kept for claude-sonnet-4 parity — every model added since sets it).
// A model's rates at one instant (epoch ms): its current fields, or the history entry in force then.
// No instant, or one after the last change, gives the current rates.
export function ratesAt(rates: ModelRates, atMs: number | undefined): ModelRates {
  const history = rates.history
  if (!history || history.length === 0 || atMs === undefined || !Number.isFinite(atMs)) return rates
  for (const entry of history) {
    if (atMs < Date.parse(entry.until)) {
      const {
        history: _history, longContextThresholdTokens: _threshold, inputAboveThresholdPerMTok: _input,
        outputAboveThresholdPerMTok: _output, cacheReadAboveThresholdPerMTok: _read,
        cacheWriteAboveThresholdPerMTok: _write, ...rest
      } = rates
      const { until: _until, ...period } = entry
      return { ...rest, ...period }
    }
  }
  return rates
}

/** The rate a cache write is billed at. A model with no cache-write price of its own (OpenAI before
 *  GPT-5.6, Google, xAI and most others) bills the tokens a call writes to its cache as ordinary
 *  input, so a 0 cache-write rate means "at the input rate", never free. */
export function cacheWriteRateOf(rates: ModelRates): number {
  return rates.cacheWritePerMTok > 0 ? rates.cacheWritePerMTok : rates.inputPerMTok
}

function longContextRates(rates: ModelRates): ModelRates {
  return {
    ...rates,
    inputPerMTok: rates.inputAboveThresholdPerMTok ?? rates.inputPerMTok,
    cacheReadPerMTok: rates.cacheReadAboveThresholdPerMTok ?? rates.cacheReadPerMTok,
    cacheWritePerMTok: rates.cacheWriteAboveThresholdPerMTok ?? rates.cacheWritePerMTok,
    outputPerMTok: rates.outputAboveThresholdPerMTok ?? rates.outputPerMTok,
  }
}

/** Whether ONE call's prompt (uncached input + cache reads + cache writes) is over the model's
 *  long-context threshold — strictly over, as every vendor words it ("over 100,000", ">272K"). */
export function isLongContextCall(
  inputTokens: number,
  cacheReadTokens: number,
  cacheWriteTokens: number,
  rates: ModelRates,
): boolean {
  if (rates.inputAboveThresholdPerMTok === undefined) return false
  const threshold = rates.longContextThresholdTokens ?? 200_000
  return inputTokens + cacheReadTokens + cacheWriteTokens > threshold
}

// Prices ONE API call. The long-context tier is a per-call surcharge, so it is only ever applied
// here — never to a sum of several calls (see calcAggregateCostWithRates). `inputTokens` is the
// uncached input only; cache reads and writes are passed separately.
export function calcCallCostWithRates(
  inputTokens: number,
  cacheReadTokens: number,
  cacheWriteTokens: number,
  outputTokens: number,
  rates: ModelRates,
): number {
  const billed = isLongContextCall(inputTokens, cacheReadTokens, cacheWriteTokens, rates) ? longContextRates(rates) : rates
  return calcAggregateCostWithRates(inputTokens, cacheReadTokens, cacheWriteTokens, outputTokens, billed)
}

// Prices a token total that may span MANY API calls (a whole session, a day, a projection) at the
// flat base rates. The long-context tier is deliberately NOT applied: a session's cumulative cache
// reads routinely exceed 200K/272K even when no single call came near it, so tiering a total would
// bill the surcharge on calls that never qualified for it. Where per-call token counts exist, use
// calcSessionCostUsd instead, which prices each call (tier included) and sums.
export function calcAggregateCostWithRates(
  inputTokens: number,
  cacheReadTokens: number,
  cacheWriteTokens: number,
  outputTokens: number,
  rates: ModelRates,
): number {
  return (inputTokens     / 1_000_000) * rates.inputPerMTok
       + (cacheReadTokens / 1_000_000) * rates.cacheReadPerMTok
       + (cacheWriteTokens/ 1_000_000) * cacheWriteRateOf(rates)
       + (outputTokens    / 1_000_000) * rates.outputPerMTok
}

/** The per-call token fields calcSessionCostUsd reads — structurally satisfied by TimelineEntry. */
export interface CostTimelineEntry {
  type: string
  model?: string
  inputTokens?: number
  outputTokens?: number
  cacheReadTokens?: number
  cacheCreateTokens?: number
  /** Of cacheCreateTokens, the writes with a 1-hour TTL (Anthropic): billed at oneHourCacheWriteRate. */
  cacheCreate1hTokens?: number
  /** When the call was made (ISO 8601): it is priced at the rate in force then (ratesAt). */
  timestamp?: string
}

/** The session fields calcSessionCostUsd reads — structurally satisfied by SessionSummaryCard. */
export interface CostSession {
  model?: string
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheCreateTokens?: number
  cacheCreate1hTokens?: number
  /** When the session started (ISO 8601): the instant its calls without a timestamp of their own,
   *  and the remainder priced on its totals, are priced at. */
  startTime?: string
  timeline?: CostTimelineEntry[]
}

function hasCallTokens(e: CostTimelineEntry): boolean {
  return (e.inputTokens ?? 0) > 0 || (e.outputTokens ?? 0) > 0
      || (e.cacheReadTokens ?? 0) > 0 || (e.cacheCreateTokens ?? 0) > 0
}

/** Anthropic bills a cache write with a 1-hour TTL at 2x the input rate; a 5-minute write is the
 *  model's cacheWritePerMTok (1.25x input). In the long-context tier it is 2x that tier's input rate.
 *  https://platform.claude.com/docs/en/about-claude/pricing (prompt caching). Verified against
 *  Claude Code's own session cost (its cost-state record): a capture's 13,357 1-hour writes on
 *  claude-opus-5-5 reconcile to the cent only at this rate. */
export function oneHourCacheWriteRate(rates: ModelRates): number {
  return rates.inputPerMTok * 2
}

/** What 1-hour writes cost on top of the 5-minute rate they are already priced at. `cacheCreate1h`
 *  is clamped to the call's cache writes (the subset can never exceed its total). */
function oneHourWriteSurcharge(cacheCreate1h: number, cacheCreate: number, rates: ModelRates): number {
  const tokens = Math.min(Math.max(0, cacheCreate1h), Math.max(0, cacheCreate))
  if (tokens <= 0) return 0
  return (tokens / 1_000_000) * Math.max(0, oneHourCacheWriteRate(rates) - cacheWriteRateOf(rates))
}

/** Whether a timeline entry is one model call that calcSessionCostUsd prices on its own: any entry
 *  that carries call tokens, whatever its type. A transcript records an assistant response that
 *  called tools as a 'tool' entry, and its tokens are a real API call; pricing only 'llm' entries
 *  dropped every tool-calling response from the cost (a tool-heavy Claude turn billed ~10%). */
export function isPricedCallEntry(e: CostTimelineEntry): boolean {
  return hasCallTokens(e)
}

/** An ISO 8601 timestamp as epoch ms, or undefined when there is none or it doesn't parse. */
function instantOf(timestamp: string | undefined): number | undefined {
  const ms = timestamp ? Date.parse(timestamp) : NaN
  return Number.isFinite(ms) ? ms : undefined
}

/** Cost of one timeline call entry. `inputTokens` is inclusive of cache reads/writes (as stored);
 *  the raw, uncached portion is what gets the input rate. The call is priced at the rate in force
 *  at its own timestamp, else at `sessionAtMs` (the session's start), else at the current rate. */
export function calcEntryCostUsd(entry: CostTimelineEntry, sessionModel: string, sessionAtMs?: number): number {
  const rates = lookupRates(entry.model || sessionModel, instantOf(entry.timestamp) ?? sessionAtMs)
  if (!rates) return 0
  const cacheRead   = entry.cacheReadTokens   ?? 0
  const cacheCreate = entry.cacheCreateTokens ?? 0
  const rawInput    = Math.max(0, (entry.inputTokens ?? 0) - cacheRead - cacheCreate)
  const billed = isLongContextCall(rawInput, cacheRead, cacheCreate, rates) ? longContextRates(rates) : rates
  return calcCallCostWithRates(rawInput, cacheRead, cacheCreate, entry.outputTokens ?? 0, rates)
       + oneHourWriteSurcharge(entry.cacheCreate1hTokens ?? 0, cacheCreate, billed)
}

/**
 * A session's cost. Whenever the timeline carries per-call token counts, each call is priced on its
 * own (at its own model, long-context tier included) and summed: that's the only way to apply a
 * per-call surcharge correctly, and it also handles sessions that span more than one model.
 *
 * The session's totals are what it shows as its tokens, so the cost never covers fewer: whatever
 * part of each total the priced calls don't account for (a call a source recorded no per-call
 * tokens for, a step whose usage only reached the session total) is priced at the session model's
 * flat rates. Without per-call data that remainder is the whole session (no long-context tier;
 * see calcAggregateCostWithRates).
 */
export function calcSessionCostUsd(session: CostSession): number {
  const modelId = session.model || ''
  const startMs = instantOf(session.startTime)
  const calls = (session.timeline ?? []).filter(isPricedCallEntry)
  let perCall = 0, input = 0, cacheRead = 0, cacheCreate = 0, cacheCreate1h = 0, output = 0
  for (const e of calls) {
    perCall += calcEntryCostUsd(e, modelId, startMs)
    const cr = e.cacheReadTokens ?? 0, cw = e.cacheCreateTokens ?? 0
    input += Math.max(0, (e.inputTokens ?? 0) - cr - cw)
    cacheRead += cr
    cacheCreate += cw
    cacheCreate1h += Math.min(cw, e.cacheCreate1hTokens ?? 0)
    output += e.outputTokens ?? 0
  }
  const rates = lookupRates(modelId, startMs)
  if (!rates) return perCall
  const totalCacheCreate = session.cacheCreateTokens ?? 0
  const totalInput = Math.max(0, session.inputTokens - session.cacheReadTokens - totalCacheCreate)
  const remainingCacheCreate = Math.max(0, totalCacheCreate - cacheCreate)
  return perCall + calcAggregateCostWithRates(
    Math.max(0, totalInput - input),
    Math.max(0, session.cacheReadTokens - cacheRead),
    remainingCacheCreate,
    Math.max(0, session.outputTokens - output),
    rates,
  ) + oneHourWriteSurcharge(Math.max(0, (session.cacheCreate1hTokens ?? 0) - cacheCreate1h), remainingCacheCreate, rates)
}
