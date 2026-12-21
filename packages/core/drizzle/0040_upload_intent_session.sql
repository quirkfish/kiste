-- Presigned URLs bound to the issuing session (#38, decision D-5; ADR 0009). `session_ref` names the session an intent
-- was issued with (derived from `sessions.token_sha256`); signing out, a password change or disabling ends it, and with
-- it the intent. NULL means: not issued via a session (token or admin token), or issued before this column existed; a
-- session intent without it no longer applies (at most one hour). There is no backfill.
ALTER TABLE `upload_intents` ADD `session_ref` text;