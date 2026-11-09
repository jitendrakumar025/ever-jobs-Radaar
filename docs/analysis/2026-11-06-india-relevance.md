# India Relevance — ATS, Job Boards, and Foreign Companies Hiring in India

**Date:** 2026-11-06 · **Audience:** Ritwiz Radaar (India-focused candidate matching)

**Evidence levels used below**
- **DATA**: measured. Sources are the Ritwiz `JobPost` store (83k rows, read-only), live ATS API probes, or the plugin sweep.
- **KNOWLEDGE**: market knowledge and the vendor's home region. This is a reasonable default, but verify before acting on it.

---

## 1. Headline findings (DATA)

| Finding | Number |
|---|---|
| himalayas share of the whole corpus | **62%** (52k jobs) |
| …of which India-eligible | **3%** (the plugin ignored `location=India`; **fixed in Spec 5027**) |
| Jobs open to India on himalayas's own country search | **6,671** |
| Sources at 95–100% India | naukri, internshala, linkedin, glassdoor |
| Sources at 0% India | devopsjobs, undpjobs, cryptocurrencyjobs, coroflot, greenjobsboard, hackernews |
| Greenhouse/Lever/Ashby boards with India openings | **72 of 300 live boards**, 1,134 India jobs |

Most enrichment spend (Gemini batch + embeddings) currently goes to jobs an Indian candidate cannot take.

---

## 2. ATS plugins (176) by India relevance

### 2a. India-relevant — keep and prioritise

| ATS | Why | Status (2026-11-06) |
|---|---|---|
| **Workday** | Large MNCs and their Indian offices (Intel, CrowdStrike, …) | ✅ working |
| **SAP SuccessFactors** | Large Indian enterprises and MNC India offices | ✅ **fixed** (Career Site Builder; Cargill India 8/8 live) |
| **SmartRecruiters** | MNCs with big India presence (Bosch: 571 India jobs) | ✅ **fixed** (descriptions, real URLs, `country=in`) |
| **Oracle Recruiting Cloud** | Enterprise / MNC | ✅ **fixed** (descriptions, working URLs, company name) |
| **Taleo** | Legacy enterprise (Cognizant, Genpact still have tenants) | ✅ **fixed** protocol. Genpact's public section is disabled. |
| **Keka** | Indian HR SaaS, used by startups and SMBs | ✅ **fixed** (embedjobs API; Cars24, Signzy live) |
| **Zoho Recruit** | Indian product, used by SMBs and staffing firms | ✅ **fixed** (parser bug, `.in` datacenter, company name) |
| **Greenhouse / Lever / Ashby** | Indian startups (Paytm, Meesho, CRED, Razorpay, Groww, Sarvam) and US firms' India teams | ✅ working |
| **Darwinbox** | Largest Indian enterprise HRMS | ⛔ blocked: Cloudflare bot protection + Turnstile on the job list. Needs an official feed or partnership. |
| **PeopleStrong** | Indian enterprise HR | ⛔ 403 on the real tenant (HDFC Life) |
| greytHR, HROne, Zimyo, TurboHire, Zwayam, PyjamaHR, Recooty | Indian HR/ATS products | ❓ no tenant found among 120 Indian company names; unverified |
| Freshteam | Freshworks (Chennai) | ❓ plugin requires an API key; needs a public-page path |
| iCIMS, Phenom, Eightfold, Avature, BrassRing, Radancy, Beamery | MNC career sites, including India roles | iCIMS/Phenom ❌ broken; others work |
| Ceipal, Oorwin, RecruitCRM, JobDiva, Bullhorn | Staffing tools used heavily by Indian IT staffing firms | ❓ unverified (KNOWLEDGE) |
| Deel, Mercor | Remote/contract hiring; Mercor already has 735 rows in JobPost | Mercor ❓ 0 jobs with directory slugs |
| Manatal, Workable, Recruitee, Breezy, BambooHR, Rippling | Global SMB, with some Indian startups | ✅ working |

### 2b. Irrelevant for India — deprioritise (KNOWLEDGE, by vendor home market)

| Region | ATS plugins |
|---|---|
| **US SMB / payroll / hourly** | adp, applicantpro, applicantstack, apploi, arcoro, careerplug, clearcompany, dayforce, eddy, fountain, harri, hireology, hiringthing, hrpartner, isolved, jazzhr, jobscore, namely, paychex, paycom, paycor, paylocity, talentreef, trakstar, ukg, vivahr, workstream, dover, sense |
| **US / CA staffing** | akkencloud, avionte, catsone, crelate, loxo, mindscope, pcrecruiter, tempworks, recruiterflow, vidcruiter |
| **UK / Ireland** | applied, breathehr, cezanne, eploy, gohire, hireful, hirehive, hireserve, jobtrain, occupop, oleeo, peoplehr, pinpoint, recruitis, recruitly, sagehr, sagepeople, trackerrms, tribepad, vincere |
| **DACH** | beesite, concludis, dvinci, heyrecruit, inrecruiting, joincom, kenjo, personio, prescreen, rexx, softgarden, umantis |
| **Nordics / Benelux / Baltics** | carerix, connexys, cvwarehouse, easycruit, emply, homerun, jobtoolz, jobylon, otys, reachmee, sympa, talentadore, teamdash, teamtailor, varbi, webcruiter |
| **France** | beetween, cleverconnect, digitalrecruiters, flatchr, taleez, talentsoft, wttj |
| **Iberia / LatAm / MENA** | bizneo, factorial, gupy (BR), sesamehr, solides (BR), talentera |
| **Australia / NZ** | elmo, employmenthero, expr3ss, jobadder, livehire, pageup, roubler, scouttalent, subscribehr |
| **Poland / Italy / Luxembourg** | traffit, altamira, skeeled |
| **China** | beisen, mokahr |
| **Unknown region (verify)** | greeting, hron, hreasily, ismartrecruit, jobsoid, niceboard, polymer, recruiteze, snaphunt, symphonytalent, workforce, workwise, cornerstone, comeet, deel, gem, hibob, talentlyft |

> "Irrelevant" means low expected yield of jobs an Indian candidate can take. These plugins can stay registered; just don't seed or schedule them for Ritwiz.

---

## 3. Job boards by India relevance

### 3a. Relevant

| Board | Evidence |
|---|---|
| **naukri** | DATA: 100% India (6.6k) |
| **internshala** | DATA: 100% India; internships now tagged (Spec 5026) |
| **linkedin** | DATA: 95% India with the India query |
| **glassdoor** | DATA: 100% India, but **stopped 2026-07-30** (needs diagnosis) |
| **indeed** | India subdomain supported, but **0 rows ever** (needs diagnosis) |
| instahyre, hasjob, google | India-specific / India-capable (KNOWLEDGE) |
| adzuna, jooble, careerjet | India editions exist; need API keys (KNOWLEDGE) |
| **himalayas** | **fixed**: country search gives 6,671 India-eligible jobs |
| wellfound, ycombinator, workatastartup | Startups, some hiring in India (DATA: YC 7% India) |
| upwork, freelancercom | Large Indian freelancer base (KNOWLEDGE) |
| bayt | Gulf jobs commonly targeted by Indian candidates (KNOWLEDGE) |

### 3b. Partially relevant — global-remote boards (most roles say "US only")

| Board | India % | Remote/global % (DATA) |
|---|---|---|
| startupjobs | 7% | 19% |
| joinrise | 5% | 5% |
| weworkremotely | 1% | 89% (often "Anywhere"; many still US-only by text) |
| cryptojobslist | 5% | 20% |
| powertofly | 8% | 0% |
| workingnomads | 2% | 23% |
| remotive | 2% | 27% |
| themuse | 2% | 72% |
| remoteok | 2% | 4% |

Not yet measured: jobicy, nodesk, realworkfromanywhere, remotefirstjobs, jobspresso, 4dayweek, web3career, plus the niche tech boards (pythonjobs, pyjobs, golangjobs, larajobs, railsjobs, elixirjobs, clojurejobs, vuejobs, drupaljobs, wordpressjobs, fossjobs, functionalworks, echojobs, iosdevjobs, androidjobs, opensourcedesignjobs, authenticjobs, dribbble, crunchboard).

### 3c. Irrelevant — country-locked outside India, or measured 0% India

| Type | Boards |
|---|---|
| **Measured 0% India (DATA)** | devopsjobs, undpjobs (location empty; check), cryptocurrencyjobs, coroflot, greenjobsboard, hackernews |
| **US-only** | usajobs, careeronestop, careerbuilder, snagajob, simplyhired, talroo, ziprecruiter, dice, builtin, higheredjobs, icrunchdata, virtualvocations, monster (US site; India's Monster is now foundit.in) |
| **Germany / Switzerland** | arbeitnow, arbeitsagentur, berlinstartupjobs, germantechjobs, stepstone, jobsch, swissdevjobs |
| **France / Iberia** | francetravail, infojobs, landingjobs |
| **UK / Europe** | reed, guardianjobs, jobsacuk, devitjobs, eurojobs |
| **Nordics** | jobindex, duunitori, jobtechdev, navjobs |
| **Poland / Ukraine / Russia** | nofluffjobs, solidjobs, djinni, headhunter, habrcareer |
| **Asia (non-India)** | jobsdb, jobstreet, mycareersfuture, jobsinjapan, bdjobs |
| **Americas** | canadajobbank, getonboard |
| **Niche (low India yield)** | conservationjobs, ecojobs, academiccareers |

**Recommended removals from Backend `config/search-queries.json`.** These are in the current 64-site India query but yield nothing for India:
- devopsjobs, cryptocurrencyjobs, coroflot, greenjobsboard, hackernews, conservationjobs, ecojobs;
- talroo, simplyhired, monster, virtualvocations (US-only).

**Applied 2026-11-07** with owner approval (64 → 53 sites). undpjobs is kept because its location field is always empty, so its India share is unknown.

---

## 4. Foreign companies hiring in India (DATA: live ATS boards, 2026-11-06)

India job counts are open roles located in India. They come from the public Greenhouse/Lever/Ashby APIs, plus the SmartRecruiters and SuccessFactors India filters.

| Company | ATS | India jobs / total |
|---|---|---|
| Bosch Group | SmartRecruiters | 571 / 5,063 |
| Okta | Greenhouse | 104 / 381 |
| Databricks | Greenhouse | 88 / 925 |
| MongoDB | Greenhouse | 78 / 370 |
| Cargill | SuccessFactors | 83 (India search) |
| Stripe | Greenhouse | 44 / 762 |
| Welo Global | Lever | 44 / 446 |
| Instawork | Greenhouse | 39 / 55 |
| GitLab | Greenhouse | 33 / 249 |
| PubMatic | Greenhouse | 30 / 74 |
| Payoneer | Greenhouse | 28 / 98 |
| OneTrust | Greenhouse | 24 / 78 |
| Glean | Greenhouse | 22 / 129 |
| Elastic | Greenhouse | 16 / 420 |
| Twilio | Greenhouse | 15 / 127 |
| Zocdoc | Greenhouse | 15 / 65 |
| Coinbase | Greenhouse | 12 / 279 |
| Speechify | Greenhouse | 12 / 738 |
| Roblox | Greenhouse | 11 / 271 |
| Airbnb | Greenhouse | 10 / 201 |
| Druva | Greenhouse | 10 / 27 |
| Wiz | Greenhouse | 9 / 113 |
| Datadog | Greenhouse | 8 / 399 |
| Sumo Logic | Greenhouse | 8 / 18 |
| Zynga | Greenhouse | 8 / 48 |
| OpenAI | Ashby | 7 / 823 |
| Legion | Greenhouse | 7 / 18 |
| Sezzle | Greenhouse | 7 / 296 |
| Anthropic | Greenhouse | 6 / 673 |
| Easyship | Greenhouse | 6 / 20 |
| Metropolis | Greenhouse | 6 / 97 |
| Observe.AI | Greenhouse | 6 / 12 |
| Zuora | Greenhouse | 6 / 36 |
| Samsara | Greenhouse | 5 / 303 |
| ShipBob | Greenhouse | 5 / 64 |
| Take-Two | Greenhouse | 5 / 34 |
| Earnin, Roku, Recorded Future, Toradex, Verra Mobility, Sandbox VR, Notion, C3 AI, Cresta, Fastly, Knowbe4, Orca Security, Anduril, … | GH / Lever / Ashby | 1–4 each |

**Indian companies on the same ATS (for contrast):** Paytm 160, Meesho 51, Sarvam 47, Zeta 23, Razorpay 19, CRED 12, 100ms 10, Groww 9, Signzy (Keka), Kissflow (Zoho).

**How these feed Ritwiz.**
- **Seeded:** Backend `config/companies.json` now holds the 17 boards that are at least 30% India, plus Bosch (`location: India`), Cargill (`location: India`), Signzy and Kissflow.
- **Not seeded:** large global boards with low India share (Okta, Databricks, MongoDB, Stripe, GitLab, …). Greenhouse/Lever cannot filter by country, so seeding them would pull hundreds of non-India jobs into enrichment.
- **Next step for those:** add a Backend-side India location filter for Tier A, then seed them.
