---
tags: [devops, docker, agents]
---

# AGENTS.md - Docker Deployment Rules

Copy this into the root of a repo as `AGENTS.md` or `CLAUDE.md`. Fill in the <placeholders>.

## Targets

- Final image size: under <200 MB>
- Cold build time: under <5 min>; warm cache under <3 min
- Container start to ready: under <15 s>

## Constraints

- Approved base images: <node:22-alpine, python:3.12-slim, gcr.io/distroless/...>
- Registry: <registry URL>
- Tag images with the git commit SHA. Never use `latest`.
- Never hardcode secrets, tokens or credentials. Use env vars or the secret manager.

## Dockerfile standards

- Use multi-stage builds; the final stage has runtime files only.
- Order layers from least to most frequently changing.
- Install production dependencies only; clean caches in the same layer.
- Keep `.dockerignore` up to date.
- Run as a non-root user. Handle SIGTERM and use an init process.
- Add HEALTHCHECK or Kubernetes probes (liveness, readiness, startup).

## Before you say you are done

1. Build the image and report its size.
2. Run the container and call the health endpoint.
3. Run a vulnerability scan (Trivy or Grype) and list high/critical findings.
4. Report before and after: image size and build time.
5. State how to roll the change back.

## Boundaries

- You may edit Dockerfiles, .dockerignore and CI build config.
- Do NOT deploy to production, change secrets, or touch registry credentials without human approval.
- Make one logical change at a time so it can be reviewed.

## Context to read first

- Runtime and platform: <Kubernetes / ECS / other>
- Current pain points: <slow builds, large image, slow starts>
- Recent failure logs: <paste or link>
