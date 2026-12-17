# Developer 2: questions to settle before building

Numbers 01-05 refer to the Indus documents. "Suggested" is a proposal, not a decision.

## Contradictions
1. **Project scope (answered).** Follow O-9: only members see a project's tasks, and
   admins bypass this. O-1 should be corrected. Managers need membership.
2. **Unlocking criteria.** PRD 7.3 allows unlock only through an approved change request.
   05 also grants a direct criteria.unlock to ADMIN, MGR and project admins.
   Suggested: no direct unlock.
3. **Marking criteria met.** Criteria lock when work starts (PRD 7.2), 05 O-3 makes them
   writable only while unlocked, and 03 has no endpoint for criteria.item.mark_met.
   Suggested: a separate endpoint that changes only `met`.
4. **Approvers.** PRD 5.2 allows several (any-of). 02 stores one approver_id.
5. **Immutable records.** 05 O-7 forbids deleting decisions and reviews. 02 cascades
   deletes into them. Reviews must also change once, from pending to completed.
   Suggested: restrict deletes and freeze a review after completion.

## Missing
6. Gate skip: required by 04 E2.5 and tests T-17/T-18, but has no endpoint in 03.
7. allow_self_review and allow_self_approval (05 O-2, O-8) have no columns in 02.
8. **Answered:** add review_comments.parent_id (PRD 6.3).
9. Who may set or change the reviewer before work starts? PATCH /tasks/{id} must
   reject reviewer_id, and the reviewer endpoint needs a special permission and reason.
10. May someone decide their own criteria change request if they hold the permission?

## Ownership
11. Who builds custom fields, bulk edit, task types, gate rules, gate skip, approval
    SLA escalation and departments?
12. QA results come from Developer 3, but QA reviews are in my area. Which record
    decides whether the QA gate has passed?
13. Are employees and organisation mine? Who owns the data behind IEmployeeDirectoryPort?

## For Developer 1
14. 02 user_roles puts the nullable scope_id in the primary key. PostgreSQL makes key
    columns NOT NULL, so org-wide roles (scope_id NULL) cannot be stored.
15. T-19 reads /audit, which is not in 03.

## Schedule
16. 04 estimates 5-7 months with 3-5 engineers. Is the target that or a 14-day MVP?

## Also open
17. Is "Pending Manager Approval" the same as "Awaiting Approval"?
18. Should a task return full history, or the last 5 events plus /history?
19. What task types exist, and which need review, QA or approval?
    (Phase 1 uses only Feature and Release. Their gates are not settled.)
20. Where the documents and Developer 1's code differ (naming, pagination, errors,
    permission codes, login), which wins?
21. Hidden task: 404 or 403?
22. Block self-review and self-approval, count only the gate rule's approver, and
    void old passes after rework?
