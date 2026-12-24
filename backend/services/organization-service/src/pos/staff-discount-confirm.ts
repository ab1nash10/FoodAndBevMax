import { createHash, createHmac } from 'node:crypto';
import { BadRequestException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';

// Its own file: PosService uses it, and StaffDiscountOtpService (which needs PosService) makes the
// tokens, so either importing the other would be a cycle.
export const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');

/**
 * A six-digit code's hash, keyed with the server's secret as the staff sign-in code is: a plain
 * hash can be matched against all million codes by anyone who reads the row or Redis value.
 */
export const codeHash = (secret: string, value: string) =>
  createHmac('sha256', secret).update(value).digest('hex');

export const unconfirmedStaffDiscount =
  'The staff discount needs the code sent to the employee’s mobile. Send it, then enter it.';

/**
 * Checks (and, for the bill, uses up) a till's staff discount confirmation: the token the till got
 * once the employee read out the code sent to their mobile, for this employee at this restaurant.
 * Used up in the bill's own transaction, so a bill that fails leaves it for the retry.
 */
export async function confirmStaffDiscount(
  client: Pick<Prisma.TransactionClient, 'staffDiscountOtp'>,
  input: { employeeCode: string; restaurantId: string; token: string | undefined },
  useUp: boolean,
): Promise<string> {
  const where: Prisma.StaffDiscountOtpWhereInput = {
    employeeCode: { equals: input.employeeCode, mode: 'insensitive' },
    expiresAt: { gt: new Date() },
    restaurantId: input.restaurantId,
    tokenHash: sha256(input.token ?? ''),
  };
  const found = input.token
    ? await client.staffDiscountOtp.findFirst({ select: { id: true }, where })
    : null;
  const used =
    found && useUp
      ? (
          await client.staffDiscountOtp.updateMany({
            data: { tokenHash: null },
            where: { ...where, id: found.id },
          })
        ).count
      : Number(Boolean(found));

  if (!found || used !== 1) throw new BadRequestException(unconfirmedStaffDiscount);

  return found.id;
}

/**
 * Uses up the confirmation an online payment was started with, for the bill made with it once
 * paid: the guest's money already has the discount, so the 15 minutes the code is good for no
 * longer matter. False when another bill used it meanwhile (the caller asks for a fresh code).
 */
export async function useStaffDiscountOf(
  client: Pick<Prisma.TransactionClient, 'staffDiscountOtp'>,
  otpId: string,
  input: { employeeCode: string; restaurantId: string },
): Promise<boolean> {
  const { count } = await client.staffDiscountOtp.updateMany({
    data: { tokenHash: null },
    where: {
      employeeCode: { equals: input.employeeCode, mode: 'insensitive' },
      id: otpId,
      restaurantId: input.restaurantId,
      tokenHash: { not: null },
    },
  });

  return count === 1;
}

/** The staff_discount_otps key of an approver's complimentary-meal code. */
// ponytail: approver codes share the staff discount code table (same send/verify/expiry rules);
// its own table if the two ever need different rules.
export const approverKey = (approverId: string) => `approver:${approverId}`;

/** Uses up the till's proof that the approver read out their code; their id when it holds. */
export async function useApproverCode(
  client: Pick<Prisma.TransactionClient, 'staffDiscountOtp'>,
  input: { approverId: string | undefined; restaurantId: string; token: string | undefined },
): Promise<string> {
  const { count } =
    input.approverId && input.token
      ? await client.staffDiscountOtp.updateMany({
          data: { tokenHash: null },
          where: {
            employeeCode: approverKey(input.approverId),
            expiresAt: { gt: new Date() },
            restaurantId: input.restaurantId,
            tokenHash: sha256(input.token),
          },
        })
      : { count: 0 };

  if (count !== 1) {
    throw new BadRequestException(
      'The complimentary meal needs the code sent to the approver. Send it, then enter it.',
    );
  }

  return input.approverId!;
}
