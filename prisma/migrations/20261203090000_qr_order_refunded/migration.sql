-- A paid QR order that could not be billed, once an admin has refunded it (Orders & reports).
-- Additive only. Re-runnable.
ALTER TYPE "QrOrderStatus" ADD VALUE IF NOT EXISTS 'REFUNDED';
