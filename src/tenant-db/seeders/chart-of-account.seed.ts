import { DataSource, IsNull } from 'typeorm';
import { Business } from '../entities/business.entity';
import { ensureDefaultChartOfAccountNodes } from '../helpers/chart-of-account-bootstrap.helper';

/**
 * Ensures every business has the full default COA template
 * (`DEFAULT_CHART_OF_ACCOUNTS`), including nodes added after the business
 * was first created (e.g. Commettee Payable `2-1-7`).
 *
 * Uses `ensureDefaultChartOfAccountNodes` (insert missing + sync name /
 * isPostable / parentCode) — not the first-time-only business seed.
 */
export async function seedDefaultChartOfAccounts(
  dataSource: DataSource,
): Promise<void> {
  console.log('🌱 Seeding default Chart of Accounts for businesses...');

  const businesses = await dataSource.getRepository(Business).find({
    where: { deletedAt: IsNull() },
    select: ['id', 'code', 'name'],
  });

  if (!businesses.length) {
    console.log(
      '⏭ No businesses yet — default COA will be created on business create.\n',
    );
    return;
  }

  for (const business of businesses) {
    await ensureDefaultChartOfAccountNodes(dataSource, business.id);
    console.log(`✅ Default COA synced for business ${business.code}`);
  }

  console.log('🌱 Chart of Accounts seeding completed.\n');
}
