# Plan — Spec 5027

| Field | Value |
| --- | --- |
| Spec ID | 5027 |
| Slug | india-ats-fixes |
| Status | implemented |
| Owner | agent |
| Created | 2026-11-06 |
| Last updated | 2026-11-09 |

1. **Diagnose:**
   - live raw-endpoint vs plugin comparison on real tenants, found via JobPost data, DNS/subdomain probes and known Indian companies;
   - capture trimmed fixtures.
2. **Fix plugins one at a time, each with fixture unit tests:**
   - SmartRecruiters → SuccessFactors (new `successfactors-csb.ts`) → Keka → Zoho Recruit → Taleo (new `taleo-enterprise.ts`) → Oracle;
   - update the Oracle spec assertions that encoded the broken URL / single-call behaviour.
3. **Live verification** on real tenants with a temporary harness, deleted afterwards. Fix the live-only failures: the Zoho multi-input page, Taleo's literal `%`, Oracle's company name.
4. **himalayas** country search.
5. **Ritwiz Backend** (not committed by the agent):
   - `companies.json` gets the India-heavy Greenhouse/Lever/Ashby boards plus the new ATS tenants;
   - optional `location` per seed is passed to ever-jobs;
   - `source-priority.ts` adds the verified ATS as tier 100.
6. **Docs:** the India relevance analysis, log, questions and index.

## Rollout
- **ever-jobs:** backward compatible. The new paths trigger only on host slugs, country locations or the embed feed; otherwise behaviour is the same as before.
- **Backend:** deploy after ever-jobs. Tier A must be enabled (`ENABLE_TIER_A_SCRAPING`) for any seed to run.
