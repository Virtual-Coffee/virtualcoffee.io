---
id: pr-template
name: PR template
mode: warning
report: coderabbit
---

Check the pull request description against .github/PULL_REQUEST_TEMPLATE.md. HTML comments in the template are guidance, not content.

Pass if the author is a bot (a login ending in `[bot]`, or a generated Renovate body), or if both hold:

- It links an issue (for example `Closes #123`) or says why there is none.
- Its Description and Methodology sections each say something about this change.

Otherwise fail, and name what is missing.
