# Spec 5035: Minimum experience from the job description

| Field | Value |
| --- | --- |
| Spec ID | 5035 |
| Slug | min-experience |
| Status | implemented |
| Owner | agent |
| Created | 2026-11-10 |
| Last updated | 2026-11-10 |

## Problem
The owner wants the minimum experience a job requires, extracted from the description and stored in the database so the site can use it.

## Scope / contracts (Ritwiz Backend)

### Extraction
The enrichment prompt and response schema gain `min_experience_years`, a required, nullable number:
- a range uses its lower bound; "N+ years" or "at least N" gives N; months become fractions;
- with several mandatory figures, the largest is used; preferred or nice-to-have figures are ignored;
- 0 only when the description takes freshers, needs no experience, or the range starts at 0;
- null when nothing is stated. It is never inferred from the title or seniority.

The value is kept only if it is a finite number from 0 to 40, rounded to one decimal; anything else is stored as null.

### Storage
Top-level `JobPost.min_experience_years`. `job_data_attributes` is a Prisma `Json` column, which the site cannot filter on in MongoDB.
- number or 0: the model's answer;
- null: the model answered that nothing is stated;
- absent: not extracted yet, or the result came from a batch submitted before this change.

A result without the field leaves the stored value as it is.

### Backfill for jobs enriched earlier
A full re-enrichment would rewrite every summary and change matching's job fingerprint. That would invalidate the existing matches and re-score each job against users; matching was live, with 6,761 Gemini evaluations in the week to 2026-11-10. So the backfill is experience-only:
- Jobs are flagged once with `needs_experience_extraction: true`.
- `aca-submit-batch` sends one experience batch per day (up to 30,000 jobs, title and description only), after the enrichment batch and separate from it.
- `aca-check-enrichment` writes `min_experience_years` and clears the flag. Summaries, embeddings and attributes are untouched.
- A job without a usable answer stays flagged. A full enrichment that answers clears the flag.

## Rollout
- Owner adds `min_experience_years Float?` to the JobPost Prisma model (optional index `[status, min_experience_years]`).
- After the Backend deploy, flag the active jobs that have no value: 54,356 on 2026-11-10. The command is in the Backend's `docs/cloud-run.md`.

## Out of scope
- Using the value in matching or ranking.
- Structured experience fields some sources already provide (e.g. Naukri's `experienceText`).
