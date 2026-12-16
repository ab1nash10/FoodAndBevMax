-- The store fills in the batch or expiry an ERP GRN left out (2026-12-09): its stock moves from
-- the old batch to the new one in the ledger as a pair of its own, not as a return and a GRN in.
ALTER TYPE "StockTransactionType" ADD VALUE IF NOT EXISTS 'GRN_BATCH_FIX_OUT';
ALTER TYPE "StockTransactionType" ADD VALUE IF NOT EXISTS 'GRN_BATCH_FIX_IN';
