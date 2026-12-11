-- A partner watcher that sees a live call outside its playbook checks in with
-- declined = true, so the desktop can say "not on this call" at once instead
-- of showing "connecting" until it gives up. A later real check-in clears it.
ALTER TABLE "partner_sessions" ADD COLUMN IF NOT EXISTS "declined" boolean DEFAULT false NOT NULL;
