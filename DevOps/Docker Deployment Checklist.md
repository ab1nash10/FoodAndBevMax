---
tags: [devops, docker, checklist]
---

# Docker Deployment Checklist

Related: [[AGENTS - Docker Deployment]]

## Image size

- [ ] Small pinned base image (alpine, slim, distroless)
- [ ] Multi-stage build; no compilers or dev deps in final image
- [ ] Production-only dependencies (`npm ci --omit=dev`, `pip install --no-cache-dir`)
- [ ] Clean package caches in the same `RUN` layer
- [ ] `.dockerignore` excludes node_modules, .git, tests, logs

## Build speed

- [ ] Layers ordered: base > system pkgs > dependency manifests > install > source
- [ ] BuildKit with cache mounts
- [ ] CI registry cache (`--cache-from` / `--cache-to`)
- [ ] Parallel stages; multi-arch only when needed

## Pull and start speed

- [ ] Registry in the same region as the cluster; pull-through cache
- [ ] Stable layers between releases
- [ ] No heavy work at container boot

## Healthy deployment

- [ ] Liveness, readiness and startup probes
- [ ] Graceful shutdown (SIGTERM) and a proper init (tini)
- [ ] Non-root user, read-only filesystem
- [ ] Resource requests and limits set
- [ ] Image scanned (Trivy/Grype) and signed
- [ ] Tagged by commit SHA, never `latest`
- [ ] Rolling or canary rollout with automatic rollback

## Working with AI agents

- [ ] Targets given (size, build time, startup time)
- [ ] Approved base images, registry and tagging rules stated
- [ ] AGENTS.md / CLAUDE.md in the repo
- [ ] Agent must build, run, hit health endpoint and scan before finishing
- [ ] Production deploys and secrets require human approval
- [ ] Small changes with before/after size and build time
- [ ] Rollback plan included
- [ ] Runtime, platform and last failure logs provided
