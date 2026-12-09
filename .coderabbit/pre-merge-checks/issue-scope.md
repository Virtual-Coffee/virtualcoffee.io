---
id: issue-scope
name: Issue scope
mode: warning
report: coderabbit
---

Compare the diff with each issue the pull request says it closes.

Pass if no issue is linked, or if the diff meets the issue's requirements and any other change is explained in the description. An issue that is only referenced ("part of", "refs", a stacked layer) need not be completed.

Fail if a requirement is unmet or an unrelated change is unexplained. Name the requirement or the file.
