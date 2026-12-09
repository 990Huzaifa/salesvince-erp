import { NotFoundException } from '@nestjs/common';
import { EntityManager, IsNull } from 'typeorm';
import {
  ChartOfAccount,
  ChartOfAccountKind,
} from '../entities/chart-of-account.entity';
import { Committee } from '../entities/committee.entity';
import { COA_PARENT_CODES } from '../chart-of-accounts/constants/coa-parent-codes';
import {
  ensureDefaultChartOfAccountNodes,
  nextChildAccountCode,
  parseAccountCodeLevels,
} from './chart-of-account-bootstrap.helper';

/**
 * Creates a postable control account for a committee under Committee Receivable
 * (`1-1-6`) and returns it. Caller sets `committee.committeeAccId`.
 */
export async function createChartOfAccountForCommittee(
  manager: EntityManager,
  committee: Pick<
    Committee,
    'businessId' | 'committeeName' | 'committeeNumber'
  >,
): Promise<ChartOfAccount> {
  await ensureDefaultChartOfAccountNodes(manager, committee.businessId);

  const parentCode = COA_PARENT_CODES.COMMITTEE_RECEIVABLE;
  const coaRepo = manager.getRepository(ChartOfAccount);

  const parent = await coaRepo.findOne({
    where: {
      businessId: committee.businessId,
      code: parentCode,
      deletedAt: IsNull(),
    },
  });
  if (!parent) {
    throw new NotFoundException(
      `Parent chart of account "${parentCode}" not found. Seed default COA first.`,
    );
  }

  const code = await nextChildAccountCode(
    coaRepo,
    committee.businessId,
    parentCode,
  );

  return coaRepo.save(
    coaRepo.create({
      businessId: committee.businessId,
      partyId: null,
      employeeId: null,
      productCategoryId: null,
      productSubCategoryId: null,
      productId: null,
      serviceId: null,
      accountKind: ChartOfAccountKind.COMMITTEE,
      code,
      parentCode,
      name: `${committee.committeeName} (${committee.committeeNumber})`,
      isPostable: true,
      ...parseAccountCodeLevels(code),
    }),
  );
}

export async function syncCommitteeChartOfAccountName(
  manager: EntityManager,
  committee: Pick<
    Committee,
    'committeeAccId' | 'committeeName' | 'committeeNumber' | 'businessId'
  >,
): Promise<void> {
  const coaRepo = manager.getRepository(ChartOfAccount);
  const account = await coaRepo.findOne({
    where: {
      id: committee.committeeAccId,
      businessId: committee.businessId,
      deletedAt: IsNull(),
    },
  });
  if (!account) {
    return;
  }

  account.name = `${committee.committeeName} (${committee.committeeNumber})`;
  await coaRepo.save(account);
}
