---
id: migration-pairs
name: Migration pairs
paths:
  - 'src/db/schema.ts'
  - 'drizzle/**'
mode: warning
report: coderabbit
---

Review path filters hide `drizzle/**/snapshot.json`, so list the changed files with git against the pull request base.

Fail if any of these holds, and name the file:

- src/db/schema.ts changes the database shape (a table, column, enum, index, constraint or default) and no new drizzle/ folder is added. Type-only, comment and relation-helper edits do not change the shape.
- A new drizzle/ folder lacks migration.sql or snapshot.json.
- A migration.sql or snapshot.json that exists on the base is edited, renamed or deleted.

Otherwise pass.
