# Meilisearch note index maintenance

Misskey runs note reindexing and index clearing in the `searchIndexMaintenance` job queue. The CLI reads the server configuration and enqueues a job. A running Misskey queue worker executes it. The control panel can show the result under **Performance** or **Job Queue**.

A Meilisearch request may reach the server even when its response is lost. Before sending a write, the worker records a reservation in the job queue's Redis database to prevent conflicting writes.

## When to retry

- If a job is already queued or running, Misskey returns `ALREADY_RUNNING`. Check its status in **Job Queue**. BullMQ can restart a stalled job up to five times. The worker checks any recorded task before continuing. Reindexing scans the requested range again from the beginning.
- If Meilisearch explicitly rejects a write before creating a task, for example because the API key lacks permission, correct the problem and submit a new job. Misskey releases the reservation for recognized authentication and request format errors.
- Once a batch succeeds, Misskey records `batchSucceeded` before checking PostgreSQL for deleted notes. If the check fails, submit a new job after the database recovers. The new job finishes the check and any necessary cleanup before starting its own operation. This also works if cleanup was canceled before submission or explicitly rejected.
- If Misskey cannot verify a write, or a submitted cleanup task fails, the reservation stays in Redis. A new request returns `SEARCH_INDEX_RECOVERY_REQUIRED`. Follow the recovery steps below before retrying. A worker with no recorded task ID will never resend an uncertain write automatically.

## Recover after an unverified write

1. Stop every Misskey process that runs queue workers and verify those processes have exited, including any stalled worker. Keep them stopped until recovery is complete.
2. In the job queue Redis database, inspect the `pending-mutation` hash for the `searchIndexMaintenance` queue. Its full key is `queue:searchIndexMaintenance:searchIndexMaintenance:pending-mutation`, with the configured job queue Redis key prefix and a colon prepended when present. The hash contains the Misskey `jobId` and, when recorded, the Meilisearch `taskUid`. For a reindex batch it also keeps the affected `noteIds` through reconciliation.
3. Verify that the submitted request has finished. Check the recorded task when its ID is available. For an unknown task ID, verify that any in-flight requests from the stopped workers have drained and that the target `<index prefix>---notes` has no related pending or processing tasks. Keep the reservation in place if the outcome remains uncertain. [Meilisearch tasks API](https://www.meilisearch.com/docs/reference/api/tasks)
4. For a reservation with `noteIds`, check those IDs on the PostgreSQL primary. Remove any documents whose source notes are gone from the target Meilisearch index and wait for that removal task to succeed.
5. Once the write is confirmed terminal or confirmed never submitted, remove that reservation hash from Redis and restart the queue workers. Review the resulting index before submitting another maintenance job.
