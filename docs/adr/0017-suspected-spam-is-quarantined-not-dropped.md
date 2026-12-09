# Suspected spam is quarantined, not dropped

## Context

`/join` has three bot defences: the honeypot and signed render timestamp in
`src/util/forms/spamGuard.ts`, and the per-IP edge rate limit. A bot that
renders the page in a real browser, waits, and submits a few times a day passes
all three. Every such submission became a `waitlisted` Application, a post in
#admin, and one more in the "waiting on a first decision" count.

The bots share a signature. In what they type: a single random mixed-case name
token and a Gmail address with dots scattered through the local part. In how
they arrive: a User-Agent wrapped in literal double quotes, rotating IPs, and
no keyboard or pointer events on the form, because values are set from script.

A content or behaviour check can misfire on a real person, and the honeypot's
answer to a failure (redirect to the thank-you page and write nothing) would
lose that person without anyone seeing it.

## Decision

`submit()` runs `suspectSpam()` (`src/util/forms/spamHeuristics.ts`) on the
name, the email and the form's interaction evidence, in that order. A match is
written as an Application with status `suspected_spam` and a
`flagged_as_spam` event naming the signal. It is not announced in Slack; the
next real announcement's footer counts it instead. The applicant sees the
ordinary thank-you page. A resubmission from a quarantined address writes
nothing only when it is itself suspect and redeems no Claim Link: anyone can
type another person's email, so a quarantined row must not stop the real person
applying.

Interaction evidence is a hidden field (`InteractionEvidence`, rendered only by
`/join`) holding counts of trusted keydown, paste, and pointerdown on a form
control. Keyless `input` events and untrusted events do not count: a script
filling fields produces exactly those. A real applicant presses a key or taps a
control, if only the required Code of Conduct checkbox. A missing or
unparseable field counts as none, which covers a bot that never ran our script
and a submit before the page's JS loaded. It quarantines and never rejects.

`suspected_spam` is a status, in a third list (`QUARANTINE_STATUSES`) beside
the queue and archive lists, not a flag column. A flag would be a second axis
the lifecycle module does not own, and every queue query would have to
remember to filter it. As a status it is a transition like any other: a human
releases it to `waitlisted`, keeping `submittedAt` as its place in the queue,
or declines it through `close()`, which sends no email. Release is refused
while the same email has a live application, so it never puts one person in
the queue twice.

An application that redeemed a Claim Link skips the check, interaction
included. A Volunteer vouched for that person, and quarantining it would spend
their Invite while hiding the application.

Only `/join` runs the content and interaction checks. The other public forms
have no quarantine status, so for them a match could only mean dropping the
submission.

Two signals are certain enough to refuse outright rather than quarantine:

- A User-Agent that begins with `"` is answered 403 site-wide by the edge
  function (`isMalformedUa()` in `src/data/botMatcher.ts`). No browser sends
  one.
- Every public form action requires a same-site `Origin` (`checkOrigin()` in
  `spamGuard.ts`, called from `intake()`). A missing or foreign Origin takes
  the honeypot's silent thank-you redirect and writes nothing.

## Consequences

- A false positive costs a reviewer a click on `/admin/waitlist/suspected-spam`
  and costs the applicant nothing. Some will happen: an initials-only address
  such as `j.r.r@` trips the email signal, and someone whose JS fails to load
  has no interaction evidence. The heuristics are tuned against that cost
  rather than to zero.
- A bot that synthesises keystrokes defeats the interaction signal; it raises
  the cost rather than closing the door.
- The heuristics match the bots seen so far; when their pattern changes, it
  changes in `spamHeuristics.ts`.
- The quarantined row is committed and only the notification is withheld, per
  docs/adr/0005.
