-- Revoke invitation data and remove the one-account-per-professional invariant.
DROP TABLE IF EXISTS professional_access_invites;
DROP INDEX IF EXISTS users_provider_id_unique_idx;
