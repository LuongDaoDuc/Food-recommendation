-- Chapter 43: device list (/auth/sessions) and self-service account deletion.
--
-- device_label: short "<browser> · <OS>" text derived from the User-Agent at
-- login. The raw User-Agent and the IP address are not stored.
ALTER TABLE "auth"."sessions"
    ADD COLUMN "device_label" VARCHAR(64);

-- user_revoke: the owner signed a device out from the session list.
ALTER TABLE "auth"."sessions"
    DROP CONSTRAINT "sessions_revoke_reason_chk",
    ADD CONSTRAINT "sessions_revoke_reason_chk"
        CHECK ("revoke_reason" IS NULL OR "revoke_reason" IN (
          'logout',
          'password_reset',
          'password_change',
          'account_disabled',
          'role_changed',
          'refresh_reuse',
          'admin_revoke',
          'user_revoke'
        ));
