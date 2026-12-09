---
id: adr-guideline-entry
name: ADR guideline entry
paths:
  - 'docs/adr/**'
mode: warning
report: coderabbit
---

Pass if this pull request neither adds nor renames a file under docs/adr/, or if every ADR it adds or renames has an entry in .coderabbit.yaml at `reviews.behavior.code_guidelines.filePatterns`, with `files` naming the ADR's current path and `applyTo` the code it governs.

Otherwise fail, and name the ADR.
