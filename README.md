# Relay

A small event delivery pipeline on AWS that shows what happens when the receiving system fails.

**Live demo:** https://louisl.dev/relay-demo &middot; **Case study:** https://louisl.dev/relay

![Relay demo](docs/demo.png)

## Architecture

![relay architecture on AWS](docs/architecture.png)

## Problem

Calling another system directly from an API request loses the event if that system is down, and a
client that retries can cause the same work to happen twice. Relay accepts the event, queues it,
retries with backoff, sets aside what can never be delivered, and ignores duplicates.

## Features

- Retries with exponential backoff (5, 10, 20 seconds)
- Dead-letter queue after four attempts
- Idempotency keys, enforced by a conditional write
- Per-event attempt history
- Fixed demo scenarios and a daily limit, so the public endpoint cannot store arbitrary content
- One IAM role per function, each limited to the calls it makes

The destination is **simulated**: the demo never sends requests to third-party systems.

## Stack

Node.js 24 on AWS Lambda (arm64), Lambda function URL, SQS, DynamoDB, CloudWatch, SNS, Terraform,
GitHub Actions with OIDC.

## Architecture

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Run the tests

```
node --test
```

No dependencies and no AWS account needed: the delivery rules take their storage and queue as arguments.

## API

| Request | Result |
|---|---|
| `POST /` with `{"scenario":"success" \| "flaky" \| "down","key":"<uuid>"}` | `202` queued, `200` duplicate, `429` daily limit |
| `GET /?id=<uuid>` | Status and attempt history |

## Deploy

1. Copy `terraform/terraform.tfvars.example` to `terraform/terraform.tfvars` and fill it in.
2. `terraform -chdir=terraform init && terraform -chdir=terraform apply`
3. Set the repository variables `AWS_ROLE_ARN`, `API_URL` and `BUCKET`.
4. Push to `main`. The workflow tests, releases both functions and publishes the demo page.

## Delivery guarantees

SQS delivers at least once, so the same message can arrive twice. Relay handles that rather than
assuming it away:

- The client sends an idempotency key, and a conditional write creates each event once.
- The worker ignores a redelivery of a finished event, and records each attempt with a conditional
  write, so two consumers cannot log the same attempt twice.
- The destination here is simulated. A real destination would also need to accept the event ID as its
  own idempotency key, because a crash after the call and before the write would repeat the call.

## Security

- The API is public and has no authentication. Input is limited to a fixed list of scenarios and a
  UUID, bodies over 200 characters are rejected, and a daily quota caps usage. One visitor can use up
  that quota for the day.
- Each function has its own IAM role limited to its table, queue and log group.
- GitHub Actions deploys through OIDC, restricted to this repository, and stores no AWS keys.

## Monitoring and troubleshooting

CloudWatch alarms email on unexpected function errors and when the oldest queued message is more than
ten minutes old. Simulated delivery failures are handled and do not alarm.

| Symptom | Check |
| --- | --- |
| Event stays `queued` | The worker's log group, and that the event source mapping is enabled |
| API returns 429 | The daily quota is used up; it resets at 00:00 UTC |
| Queue-age alarm | Worker errors or throttling in CloudWatch |

## Cost

Designed to stay inside the AWS always-free allowances: Lambda, SQS (1 million requests a month) and
25 units of provisioned DynamoDB capacity.

## Limits and future work

- The function URL has no request throttling. The daily limit bounds writes, not calls.
- Terraform state is local.
- Next: signed webhooks to a real destination, and a redrive button for dead-lettered events.
