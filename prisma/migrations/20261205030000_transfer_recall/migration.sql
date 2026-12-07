-- A sent transfer recalled by its sender before anyone received it: its stock goes back to the
-- source under this type. ADD VALUE cannot run in a transaction block, and is safe to re-run.
ALTER TYPE "StockTransactionType" ADD VALUE IF NOT EXISTS 'TRANSFER_RECALL_IN';
