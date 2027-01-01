# Architecture

```mermaid
flowchart LR
  B[Demo page on louisl.dev] -->|POST / GET| A[API Lambda<br/>function URL]
  A -->|conditional put| D[(DynamoDB)]
  A -->|send id| Q[SQS queue]
  Q -->|batch of 1, max 2 concurrent| W[Worker Lambda]
  W -->|status and history| D
  W -->|failure: extend visibility| Q
  Q -->|4th failed receive| DLQ[Dead-letter queue]
  A -. errors .-> C[CloudWatch alarm] --> S[SNS email]
  W -. errors .-> C
```

## Delivery

```mermaid
sequenceDiagram
  participant A as API
  participant Q as SQS
  participant W as Worker
  A->>Q: event id
  Q->>W: attempt 1
  W-->>Q: fail, visible again in 5s
  Q->>W: attempt 2
  W-->>Q: fail, visible again in 10s
  Q->>W: attempt 3
  W->>Q: success, delete
```

## Decisions

- **Partial batch responses** report a failed delivery without raising a function error, so expected
  failures do not trigger alarms.
- **Visibility timeout as backoff:** no scheduler or extra state machine is needed.
- **Idempotency at both ends:** a conditional write stops duplicate requests, and the worker skips
  events already delivered, because SQS delivers at least once.
- **Repairing a lost send:** the record is written before the message is queued. If queuing fails, a
  retry with the same key, at least 30 seconds later, sends it. There is no background sweeper, so an
  event nobody retries stays queued until it expires after 24 hours.
- **Function URL instead of API Gateway:** no charge beyond Lambda. The trade-off is no throttling.
- **Provisioned DynamoDB** because the always-free allowance does not cover on-demand.

## CI/CD

```mermaid
flowchart LR
  P[push to main] --> T[tests, terraform fmt and validate] --> O[OIDC role] --> L[update both Lambdas]
  O --> H[publish demo page]
```

The deploy role can update these two functions and write one object. It cannot change infrastructure.

## Security

No stored AWS keys, encrypted queues, fixed input values only, 200 byte body limit, CORS restricted to
the site, records expire after a day.
