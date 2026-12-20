# LeanAI cost-cap policy (Dec 2026)

Status: **approved pre-launch allowances; provider rates and FX are planning estimates, not verified profitability**

## Employees vs billed sites (founder t116u)

- LEH bills **number of sites** in the subscription, not headcount. **Unlimited employees/memberships per site** on every plan — no seat cap, no per-user fee, no plan band by employee count.
- Headcounts below (120, 500, 1,000) appear **only** in illustrative cost scenarios. They are **not** product limits and must not drive onboarding, invites, or enforcement.
- LeanAI cost credits are a **pooled organisation allowance** scaled by subscribed **site quantity**, never a per-user or per-employee cap.

## Evidence boundaries

- Hosted telemetry to date (65 runs, 49 completed) is **test-heavy and not representative** of Cornwall production sites used only as **illustrative** employee-count scenarios (e.g. 120, 500, 1,000 employees, multi-site).
- Internal rate-card rows marked **illustration** must not be relabelled **verified** until each model id and USD rate is reconciled with [OpenAI pricing](https://platform.openai.com/docs/pricing) (input, cached input, output, reasoning, tool rules).
- Supabase costs are **per project**, not per customer site — do not multiply platform free tiers per tenant ([Supabase pricing](https://supabase.com/pricing)). Netlify and other hosting sit outside gross-margin maths here.

## Illustrative adoption (not market research, not product limits)

These rows model **possible AI usage** for internal cost stress-tests only. Adoption % is not a plan entitlement and does not cap memberships.

| Scenario | Assumption (illustrative) | Indicative runs/mo at **1,000-employee cost scenario** |
| --- | --- | ---: |
| Low | 10% of that headcount × 5 runs/mo | 500 |
| Base | 20% × 15 | 3,000 |
| High | 35% × 40 | 14,000 |

Repeat the same logic for **120-** or **500-employee** scenario sites when modelling margin — still with unlimited actual memberships allowed.

Uncapped high adoption on Essentials (£499/site) can exceed subscription revenue — **internal safeguards required before hard enforcement**.

## Enforced monthly allowances

| Plan | Allowance per site per monthly period | Internal cost credits |
| --- | ---: | ---: |
| Internal Free Trial (one site) | £5 | 5,000 |
| Essentials | £30 | 30,000 |
| Professional | £60 | 60,000 |
| Founder / Enterprise | £60 | 60,000 |
| No subscription / expired trial / non-operational subscription | £0 | 0 |

**Unit:** 1 cost credit = **1000 micro-GBP** (£0.001) of customer budget at settlement (`LEANAI_CREDIT_MICRO_GBP_PER_CREDIT` in app code and `private.leanai_micro_gbp_per_credit()` in SQL).  
`30,000` credits × £0.001 = **£30** Essentials budget (not tokens).

Pooled organisation allowance scales by **subscribed site quantity**. The 30-day internal trial is limited to £5 for its one site. Annual subscriptions still reset on a monthly allowance period. Only operational subscription states (including entitled grace periods) or an unexpired provisioned internal trial qualify. Admission is always enforced; there is no organisation toggle to turn it off.

## Settlement principles

- Reserve maximum admission cost, settle actual usage, idempotent retries.
- Do **not** double-count reasoning inside output or cached inside input when costing.
- Count actual token and web-search usage, including overruns. Where billed usage is unknown (missing usage, invalid rate snapshot, or failed run after provider dispatch), consume the reservation. Release the reservation when the provider was never dispatched.
- This cap is expressed using planning rates and FX, not a guarantee about the provider’s invoice. Any unforeseen overrun is counted and reduces future headroom.
- No automatic top-ups, overage invoices, or storage egress billing to customers.

## Next verification steps

1. Match live router model ids to official price tables.
2. Export 30-day production token histograms per workflow after Essentials launch.
3. Reconcile internal 5% soft alert against verified USD estimates only.
