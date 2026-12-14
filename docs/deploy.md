# Deploying the demo instance

Target: one Docker web service on **Render's free plan**, with the database on **Neon's free Postgres**.

| | Render free web service | Neon free Postgres |
|---|---|---|
| Why | Builds the repo's `Dockerfile` from GitHub; [`render.yaml`](../render.yaml) describes it | Doesn't expire. Render's free Postgres is deleted 30 days after creation, plus a 14-day grace period, which is too close to the end of judging. |
| Limits to know | 512 MB, 0.1 CPU. Sleeps after about 15 minutes without traffic; the first request after that waits while it starts. Shares 750 free instance hours a month. | 1 GB storage per project. Compute suspends after 5 minutes idle and resumes on the next query. |

These terms come from the providers' pages and third-party summaries in December 2026. Check [render.com/docs/free](https://render.com/docs/free) and [neon.com/docs/introduction/plans](https://neon.com/docs/introduction/plans) before relying on them; free tiers change.

You create both accounts and enter every secret yourself. Nothing below needs a secret in the repository.

## 1. Database (Neon)

1. Create a Neon project. Pick Postgres 17 and a region near Render's Oregon region, such as AWS US West (Oregon).
2. Copy the **direct** connection string, not the pooled one. The pooled host name contains `-pooler`, and its transaction pooling doesn't work with the prepared statements the server uses. The string should end in `?sslmode=require`.

The server applies migrations itself on start (`MIGRATE_ON_START=true`).

## 2. Secrets to have ready

- `DATABASE_URL`: the Neon string from step 1.
- `SIGNUP_INVITE_CODE`: generate one with `openssl rand -hex 16`. Anyone with it can sign up, so share it only with judges and testers.
- `APP_ORIGIN`: the service's public URL, for example `https://tracelyth.onrender.com`. Render shows the real one after creation; if the name is taken it adds a suffix. Enter your best guess and correct it in step 4.
- `ANTHROPIC_API_KEY`: optional. Leave it blank to keep AI write-ups off. Blank counts as unset.

## 3. Web service (Render)

1. Render needs to see the GitHub repository: grant its GitHub app access to `naman39/tracelyth`. A private repo works too.
2. In Render, choose **New → Blueprint**, pick the repository, and Render reads `render.yaml`.
3. Enter the secrets when prompted. Render asks for `sync: false` values only when the Blueprint is first created; to change one later, edit it on the service's **Environment** page.
4. Wait for the first deploy, then compare the service URL with `APP_ORIGIN`. If they differ, fix `APP_ORIGIN` and redeploy. Until they match, every dashboard write fails the same-origin check with 403.

Later deploys happen on each commit to `main` once its CI checks pass (`autoDeployTrigger: checksPass`).

## 4. Check it

```bash
curl -fsS https://YOUR-SERVICE.onrender.com/healthz
```

It should return `"database":"ok"`. Then check the headers:

```bash
curl -fsS -D - -o /dev/null https://YOUR-SERVICE.onrender.com/
```

Look for `strict-transport-security`, `content-security-policy` and `x-content-type-options: nosniff`. CI checks the same headers on the built image.

## 5. Load the demo

From the repository root, with the URL, a demo account and the invite code in your shell. Type the password at a prompt so it stays out of your shell history:

```bash
export TRACELYTH_URL=https://YOUR-SERVICE.onrender.com DEMO_EMAIL=you@example.com
read -rs DEMO_PASSWORD && export DEMO_PASSWORD
read -rs INVITE_CODE && export INVITE_CODE
eval "$(scripts/demo/seed.sh)"
```

The seed script prints `export TRACELYTH_API_KEY=… PROJECT_ID=…`; `eval` sets them. Then run the agent:

```bash
cd examples/research-agent
uv run research-agent run --scenario normal --scripted
uv run research-agent run --scenario injection --scripted
```

Scripted runs are labelled "Scripted (synthetic)" in the dashboard. For a run with a real model, set Anthropic credentials for the agent and leave out `--scripted`. Those runs cost money and are not repeatable.

## 6. Check the rate limits see real client addresses

The server rate-limits sign-up and log-in by client address. With `TRUST_PROXY=true` it takes the last `X-Forwarded-For` entry, the one Render's load balancer adds. Render's docs don't say how many proxies sit in front of a service. If the last entry turns out to be a proxy's own address, every visitor shares one bucket of 30 log-in attempts per 15 minutes. That's not a hole: each account still has its own limit. But judges could be locked out by one another.

To test it:

1. From your own network, make 31 failed log-in attempts, spread across several unknown email addresses so the per-account limit doesn't trigger first. You should get 429.
2. Within 15 minutes, try one log-in from another network, such as a phone hotspot.

If that one also gets 429, the address is shared. Tell me, and I'll make the number of trusted proxies configurable.

## 7. Before recording or judging

The free service sleeps after about 15 minutes idle. Open the dashboard a minute before you record or share the link, so nobody waits through a cold start.
