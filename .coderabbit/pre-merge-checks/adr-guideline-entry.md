---
id: adr-guideline-entry
name: ADR guideline entry
paths:
  - 'docs/adr/**'
mode: warning
report: coderabbit
---

Pass if this pull request adds no file under docs/adr/, or if every ADR it adds has an entry in .coderabbit.yaml at `reviews.behavior.code_guidelines.filePatterns`, with `files` naming the ADR and `applyTo` the code it governs. A renamed ADR needs its entry updated.

Otherwise fail, and name the ADR.
