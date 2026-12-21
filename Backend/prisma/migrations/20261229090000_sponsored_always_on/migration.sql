-- Chapter 163 (user decision 2026-12-21): Free accounts can no longer turn sponsored suggestions off; the block
-- under meal plans is always shown to Free accounts (Premium still never sees it inside a plan). Nothing reads
-- who turned them off any more, so the table goes. Earlier choices stay in the audit log (sponsored.opt_in/opt_out).

DROP TABLE "app"."sponsored_opt_outs";
