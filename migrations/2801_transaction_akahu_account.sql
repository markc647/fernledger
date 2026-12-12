-- Which Akahu account brought a Synced Transaction in (Akahu's `acc_...`), so that an Account linked again keeps what the old link
-- brought in: Akahu not returning a Transaction means it was withdrawn only when the Akahu account asked is the one it came from
-- (worker/sync.ts: WITHDRAWN). Add-only, nullable (ADR 0009). Every Sync writes it on the rows Akahu returns.
--
-- NULL for an imported Transaction, and for one synced before this migration until a Sync returns it again. Those are not filled in from
-- the Account's link of today: an Account already linked again would have its old link's Transactions taken for the new one's, and removed.
ALTER TABLE transactions ADD COLUMN akahu_account_id TEXT;
