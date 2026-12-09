import { DataSource, EntityManager, IsNull } from 'typeorm';
import { CommitteeInstalment } from '../entities/committee-instalment.entity';
import { CommitteePaymentVoucher } from '../entities/committee-payment-voucher.entity';
import { VoucherStatus } from '../entities/voucher.entity';

function roundAmount(value: number): number {
  return Math.round(value * 100) / 100;
}

/**
 * Unpaid remainder of an instalment is profit (not outstanding).
 * profit = max(0, instalmentAmount − Σ posted CPV paymentAmount)
 */
export function computeCommitteeInstalmentProfit(
  instalmentAmount: number,
  paidAmount: number,
): number {
  return Math.max(0, roundAmount(instalmentAmount - paidAmount));
}

export async function sumPostedCommitteeInstalmentPayments(
  db: DataSource | EntityManager,
  instalmentId: string,
): Promise<number> {
  const raw = await db
    .getRepository(CommitteePaymentVoucher)
    .createQueryBuilder('v')
    .select('COALESCE(SUM(v.paymentAmount), 0)', 'paid')
    .where('v.committeeInstalmentId = :instalmentId', { instalmentId })
    .andWhere('v.status = :status', { status: VoucherStatus.PAID })
    .getRawOne<{ paid: string | number }>();

  return roundAmount(Number(raw?.paid ?? 0));
}

export async function sumPostedCommitteeInstalmentPaymentsByIds(
  db: DataSource | EntityManager,
  instalmentIds: string[],
): Promise<Map<string, number>> {
  const map = new Map<string, number>();
  for (const id of instalmentIds) {
    map.set(id, 0);
  }
  if (!instalmentIds.length) {
    return map;
  }

  const rows = await db
    .getRepository(CommitteePaymentVoucher)
    .createQueryBuilder('v')
    .select('v.committeeInstalmentId', 'instalmentId')
    .addSelect('COALESCE(SUM(v.paymentAmount), 0)', 'paid')
    .where('v.committeeInstalmentId IN (:...instalmentIds)', { instalmentIds })
    .andWhere('v.status = :status', { status: VoucherStatus.PAID })
    .groupBy('v.committeeInstalmentId')
    .getRawMany<{ instalmentId: string; paid: string | number }>();

  for (const row of rows) {
    map.set(row.instalmentId, roundAmount(Number(row.paid ?? 0)));
  }
  return map;
}

/** Persist profit on the instalment from posted payments. */
export async function syncCommitteeInstalmentProfit(
  db: DataSource | EntityManager,
  instalmentId: string,
): Promise<{ paidAmount: number; profit: number }> {
  const instalment = await db.getRepository(CommitteeInstalment).findOne({
    where: { id: instalmentId, deletedAt: IsNull() },
  });
  if (!instalment) {
    return { paidAmount: 0, profit: 0 };
  }

  const paidAmount = await sumPostedCommitteeInstalmentPayments(db, instalmentId);
  const profit = computeCommitteeInstalmentProfit(
    Number(instalment.instalmentAmount),
    paidAmount,
  );

  if (roundAmount(Number(instalment.profit ?? 0)) !== profit) {
    instalment.profit = profit;
    await db.getRepository(CommitteeInstalment).save(instalment);
  }

  return { paidAmount, profit };
}

export async function syncCommitteeInstalmentProfits(
  db: DataSource | EntityManager,
  instalmentIds: string[],
): Promise<void> {
  const uniqueIds = [...new Set(instalmentIds.filter(Boolean))];
  for (const instalmentId of uniqueIds) {
    await syncCommitteeInstalmentProfit(db, instalmentId);
  }
}

export function paymentStatusForInstalment(
  instalmentAmount: number,
  paidAmount: number,
): 'UNPAID' | 'PARTIAL' | 'PAID' {
  const amount = roundAmount(instalmentAmount);
  const paid = roundAmount(paidAmount);
  if (paid <= 0) return 'UNPAID';
  if (paid + 0.0001 >= amount) return 'PAID';
  return 'PARTIAL';
}
