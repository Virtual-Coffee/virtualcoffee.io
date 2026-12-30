# Partner Links skip both approvals

## Context

Membership takes two approvals: a Coffee Invite off the Waitlist, then a
Membership Approval after the applicant attends a Coffee. OSWeave partner
organisations bring cohorts who have already been vetted by the partner, and
the hacktoberfest#127 discussion asked for a way in that does not queue each
of them for a Coffee. Before this, a partner cohort was a set of ordinary
signups with a string tag such as `osweave::stsd`, which no query owned.

A Claim Link (docs/adr/0011) is single-use and leaves its application on the
Waitlist with priority; it does not fit a cohort of unknown size.

## Decision

A Partner has one reusable Partner Link, `/join?partner=<code>`, limited by a
Partner Quota. The quota is an append-only ledger, `partner_quota_ledger`, in
the pattern of the Invite Allowance (docs/adr/0011): rows are `grant`,
`adjust` (with a required reason, never below zero) or `redeem`, and the
balance is their sum. `src/lib/partners/partners.ts` is its one writer. The
code is stored readable so the link can be copied again; rotating replaces it
and the old link stops resolving at once.

Redeeming the link makes the applicant a `member` directly, with
`source = 'partner_invite'` and the Partner attached. One transaction locks the
Partner row, writes or promotes the application, writes the `redeem` row if
the balance allows (rolling everything back if not), and issues the
`/join-slack` token; the `partnerWelcome`
email and the #admin announcement follow, per docs/adr/0005. The spam heuristic
is skipped, as for a Claim Link (docs/adr/0017): the Partner vouches for the
person.

An existing `waitlisted`, `coffee_invited`, `declined` or `suspected_spam`
application for the same email is promoted and spends a slot; a `withdrawn` or
`lapsed` one is left as history and a new application is written. Only the
newest promotable row is promoted; older open rows for the email are closed
as `withdrawn` so they leave the queue. A Partner's
vouching outranks an earlier Decline. A Coffee invite is only an email already sent, so
promoting a `coffee_invited` application leaves nothing open to close. An email that is already a `member`
spends nothing.

A disabled or exhausted link shows "this link is no longer active" instead of
the form. A submission that loses the race for the last slot is rejected the
same way and nothing is saved.

The `partner_manager` Role holds only the `partners` Section
(docs/adr/0006). It sees each redeemer's name, email and date, and can resend
the welcome email.

## Consequences

- A Partner Member never attends a Coffee before joining Slack. The Partner
  Quota is the only limit on how many arrive this way.
- A Decline can be undone by anyone holding a Partner Link. Disabling or
  rotating the link is the remedy when a link leaks. Creating, rotating,
  disabling and re-enabling a link are recorded in the Partner's History
  (`partner_event`), with the maintainer and an optional reason.
- A waitlist submit and a Partner join for one email take the same
  transaction-scoped advisory lock (`hashtext(lower(email))`) before their
  duplicate check, so concurrent writers leave one live application and spend
  one slot. The check is still a lookup, not a unique index, because the
  imported history holds duplicates.
- `partner_manager` holds applicant emails for the Partner's redeemers, and
  may belong to someone outside the VC maintainers.
