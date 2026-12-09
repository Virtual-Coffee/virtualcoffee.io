---
id: review-style
---

Keep comments short: one or two sentences plus file:line. Where a rule cites an ADR under docs/adr/, link the ADR instead of restating it.

PRs may target a parent branch rather than main (stacked PRs); review only the diff against the PR base.

Before flagging a race, missing retry or stale read, check the ADR or code comment at that site: documented best-effort checks and post-commit sends are intentional. If you still disagree, cite the ADR.

When a PR bumps any dependency to a new major version, read its release notes or changelog and check this repo's usages for breaking changes; flag code that must change, not the bump itself.
