# Durable async search storage — rz-ever-jobs (Spec 5025)

## Behavior

The async API stores each request in MongoDB before returning its job ID.
A worker claims pending requests using a three-minute lease, renewed every
30 seconds. One search runs at a time per API instance. On restart, the worker
reclaims expired leases and reruns the saved search under the original ID.
Scrapers do not resume browser/page state; interrupted external work may repeat.

Completed result JSON is stored in MongoDB GridFS. The manifest becomes done only
after that upload succeeds. A completed upload left by a crash before the manifest
checkpoint is recovered without rescraping. Status, requests and results survive
process restarts and work across replicas. Never use container-local storage for
these collections.

Unacknowledged completed results have NO time-based expiry. Pending records also
have no TTL. This intentionally retains storage while the consumer is unavailable.
Monitor backlog and disk usage; do not add a TTL index to these manifests or the
GridFS collections.

## Collections and ownership

Use the existing Atlas cluster. `ASYNC_SEARCH_MONGODB_DB` selects the database
explicitly; using your existing `wize` database is supported. These collections
are separate from the Radaar backend's `ScrapeSearch` collection:

| Collection | Contents |
| --- | --- |
| EverJobsAsyncSearch | Request, state, lease, GridFS pointer and acknowledgement tombstone |
| everJobsAsyncResults.files | GridFS file metadata |
| everJobsAsyncResults.chunks | GridFS raw JSON chunks |

The driver creates the collections and required indexes. The optional
[Prisma manifest model](durable-async-search.prisma) exposes metadata in the website;
GridFS collections are owned by the MongoDB driver and do not need Prisma models.
Driver writes use majority write concern. The API refuses to start when required
connection settings are missing or MongoDB is unavailable; it never falls back to
an in-memory store.

GridFS is used so a complete search does not need to fit in a single MongoDB
document. See the [official Node driver GridFS guide](https://www.mongodb.com/docs/drivers/node/current/crud/gridfs/).

## API and acknowledgement

- `POST /api/jobs/search/submit`: same input/query options and `{jobId}` response.
  A successful 202 means the request has been persisted, not that scraping finished.
  An optional `Idempotency-Key` header (8–128 of `A–Z a–z 0–9 . _ : -`) becomes the
  jobId. Repeating the key returns the same search, so a client whose response was
  lost can retry safely (Spec 5034). A malformed key returns 400.
- `GET /api/jobs/search/submit/:jobId`: pending, done with full result, or failed
  with an error. Unknown IDs return 404.
- `POST /api/jobs/search/submit/:jobId/ack`: call only after durable consumer
  ingestion. Returns 204 after cleanup; repeated calls are safe. Pending/failed
  searches return 409; unknown IDs return 404.
- After acknowledgement, GET returns `status: "acknowledged"` without the raw result.

ACK commits a tombstone first, then deletes ONLY that search's raw GridFS file
metadata/chunks, including incomplete attempt files. It does not drop a database
or a collection, and never deletes JobPost, ScrapeSearch, or user profiles.
Cleanup errors leave a durable retry marker. The worker retries cleanup, including
a daily recheck of older acknowledged tombstones for late stale-worker uploads.
Small acknowledgement tombstones are retained for idempotence.

The Radaar backend now ACKs after its Mongo JobPost ingestion checkpoint, before
deleting its own GCS snapshot. An ACK timeout retries from the ingested state
without rescraping or writing jobs again. Its 404/405 fallback supports deployment
against an older provider with no ACK route. After both images are updated, output
normally exists in both GridFS and GCS only during transfer/import.

The route uses the same global API-key guard as the other job endpoints. Configure
matching keys on ever-jobs and the backend when API-key authentication is enabled.

## Production configuration and rollout

Required on the **Azure Container App rz-ever-jobs**, not on the GCP jobs:

```dotenv
ASYNC_SEARCH_MONGODB_URI=<Atlas connection string supplied as an Azure secret>
ASYNC_SEARCH_MONGODB_DB=wize
```

The database identity needs read/write/index permissions for the three collections.
Use a secret reference for the URI; do not bake it into the image or commit it.
MongoDB driver 7.7.0 is pinned; the existing Dockerfile uses Node 24.

1. Add the two settings and ensure this Azure app can reach Atlas using your
   existing network policy. Keep at least one replica running for background work;
   start with maxReplicas=1 to bound source scraping pressure.
2. Build and deploy the new ever-jobs image to **rz-ever-jobs**. Plan around any
   old in-memory searches: a revision restart cannot migrate their unsaved state.
3. Build and deploy the updated Radaar backend image to aca-scrape-cycle and
   aca-check-enrichment. Those jobs already have EVER_JOBS_BASE_URL pointing at
   rz-ever-jobs and VERTEX_BATCH_OUTPUT_BUCKET. Preserve both settings.
4. Keep the existing 15-minute enrichment-check schedule. No new scheduler or
   webhook is required.

PowerShell command template (use the app's existing resource group, registry and
secret provisioning process):

```powershell
$RESOURCE_GROUP = 'YOUR_EXISTING_RESOURCE_GROUP'
$ACR = 'YOUR_EXISTING_ACR_NAME'
$TAG = "durable-async-$(Get-Date -Format yyyyMMdd-HHmmss)"
# First provision Azure secret "async-search-mongodb-uri" with the Atlas URI.
# Configure the new secret/env and image together to avoid starting the new image without Mongo.
az acr build --registry $ACR --image "ever-jobs:$TAG" .
if ($LASTEXITCODE -ne 0) { throw 'Image build failed' }
$LOGIN_SERVER = az acr show --name $ACR --query loginServer -o tsv
if ($LASTEXITCODE -ne 0) { throw 'Registry lookup failed' }
az containerapp update --name rz-ever-jobs --resource-group $RESOURCE_GROUP --image "$LOGIN_SERVER/ever-jobs:$TAG" --set-env-vars ASYNC_SEARCH_MONGODB_URI=secretref:async-search-mongodb-uri ASYNC_SEARCH_MONGODB_DB=wize --min-replicas 1 --max-replicas 1
```

Provision the secret through Azure Portal or your established secret manager.
Nothing in this implementation automatically copies credentials or deploys images.

## Verification and limits

Validated locally on 2026-10-17: 40 provider tests, API typecheck/build, and 93
backend tests plus backend build passed. ESLint could not run because this
repository has no ESLint configuration. No cloud deployment or database operation
was performed.


Local checks:
```powershell
node_modules\.bin\jest.cmd --runInBand --silent --runTestsByPath packages/plugins/store-async-mongo/__tests__/mongo-async-search.integration.spec.ts apps/api/src/jobs/__tests__/jobs-async-store.service.spec.ts apps/api/src/jobs/__tests__/jobs.controller.spec.ts
node_modules\.bin\nest.cmd build api
```

Storage tests use an isolated in-memory driver fixture: no sockets, database
creation or deletion. There is no live-database test path; MongoClient construction
is blocked in this suite. This verifies our recovery/retention logic, not real
Atlas connectivity or GridFS driver behavior. No live database was modified.

After deployment, use a small allowed source query and record its ID. Confirm the
manifest is pending, wait for done, restart the app, and fetch that same ID again.
After the backend imports it, confirm the manifest is acknowledged and only its
GridFS payload is removed. Do not manually ACK a production result before ingestion.

Provider restarts during scraping cause at-least-once scraping under the same ID.
Response loss during the original submit remains ambiguous: there is no client
idempotency-key contract in this change. This does not recover data already lost
by the old in-memory implementation. MongoDB availability/backups remain necessary.
No email notifications or production database changes are part of this code change.

## Null search-option fix (2026-10-17)

A failed async search can report `Cannot read properties of null (reading 'toLowerCase')`
after the sources have finished. The controller originally stored omitted option
properties as undefined, but the Mongo driver uses ignoreUndefined=false by
default and serializes those properties as null. The dedup parser ran after
scraping and accepted undefined but not null, so it failed before GridFS upload.
The liveness and legitimacy parsers had the same issue.

The parser now treats null and undefined as absent, keeping dedup enabled and
optional liveness/legitimacy disabled. Existing explicit option strings retain
their behavior. New search insertions use ignoreUndefined=true, including nested
request fields. Existing null records are supported without a database migration.

Verification: reproduced the exact TypeError using the real BSON serializer
locally, then passed 49 tests across the options, controller, worker and storage
suites. API typecheck and Nest build passed. No live database operation, deployment,
or restart was performed. The new tests supplement the original in-memory fixtures
with actual BSON conversion so this serialization gap is covered.

Only the rz-ever-jobs image needs updating. No new environment variables,
backend image, or Prisma schema changes are required for this fix. Keep the
existing ASYNC_SEARCH_MONGODB_URI and ASYNC_SEARCH_MONGODB_DB settings.

Run when ready to deploy, from the ever-jobs repository in PowerShell:

```powershell
$RESOURCE_GROUP = 'YOUR_EXISTING_RESOURCE_GROUP'
$ACR = 'YOUR_EXISTING_ACR_NAME'
$TAG = "fix-null-search-options-$(Get-Date -Format yyyyMMdd-HHmmss)"

az acr build --registry $ACR --image "ever-jobs:$TAG" .
if ($LASTEXITCODE -ne 0) { throw 'Image build failed' }

$LOGIN_SERVER = az acr show --name $ACR --query loginServer -o tsv
if ($LASTEXITCODE -ne 0) { throw 'Registry lookup failed' }

az containerapp update --name rz-ever-jobs --resource-group $RESOURCE_GROUP --image "$LOGIN_SERVER/ever-jobs:$TAG"
if ($LASTEXITCODE -ne 0) { throw 'Provider deployment failed' }
```

Already failed searches remain failed; this patch does not requeue them or recover
their unsaved raw results. After deployment, the next scheduled backend scrape
execution submits a fresh search for a terminal failed slot. Then verify the new
search reaches backend complete / provider acknowledged and that its GridFS
payload and GCS snapshot are removed.
