# 003. Enforce agent limits outside the model

The planned reasoning adapter returns proposals. Application-owned code will validate the tool allowlist, arguments, evidence identifiers, policy, approvals and budgets before dispatch. The agent receives no database credentials or cluster write client. Future trajectory events will record refusals, elapsed time and consumed budgets. Phase 1 supplies the durable event stream for this work.
