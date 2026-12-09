---
id: admin-access-gates
name: Admin access gates
paths:
  - 'src/app/admin/**'
exclude:
  - '**/*.test.ts'
  - '**/*.test.tsx'
mode: warning
report: coderabbit
---

Every page, route handler and exported server action under src/app/admin/ that this pull request adds or changes must call `requirePermission()` before it reads or writes data, directly or through a helper in the same file. The layout does not count as a gate (docs/adr/0003).

Exempt: src/app/admin/sign-in/, the `(protected)` layout, and the dashboard at `(protected)/page.tsx`, which use `requireSession()` or `getSession()`. Client components and modules with no page, route or server action pass.

Fail if one is ungated, if it names a Section that does not own the data it touches (CoC reports need `coc`), or if a mutation asks only for `read`. Name the file and function.
