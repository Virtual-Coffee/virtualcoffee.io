---
id: html-sanitizing
paths:
  - 'src/**'
---

HTML from any external source passes through src/util/sanitizeCmsData.ts, the one allowlist; do not add a second sanitizer or rehype-sanitize config.

In `.tsx` files, dangerouslySetInnerHTML takes only output of sanitizeCmsData (lint rule vc/no-raw-dangerously-set-inner-html).
