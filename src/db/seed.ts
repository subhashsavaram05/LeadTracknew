import * as dotenv from 'dotenv';
import { eq } from 'drizzle-orm';
import { hashPassword } from '../lib/auth-crypto.ts';
import { db } from './index.ts';
import { users } from './schema.ts';
import { ensureBaseMetadata, seedDemoDataset } from './seed-core.ts';

dotenv.config();

async function main() {
  await ensureBaseMetadata();

  const adminEmail = (process.env['ADMIN_EMAIL'] ?? '').trim().toLowerCase();
  const adminPassword = process.env['ADMIN_INITIAL_PASSWORD'] ?? '';
  const seedDemo = process.env['SEED_DEMO_DATA'] === 'true';

  if (!adminEmail || adminPassword.length < 8) {
    console.log('Base stages, products, and lead sources ensured.');
    console.log('To create a Master Admin via CLI, set ADMIN_EMAIL and ADMIN_INITIAL_PASSWORD (min 8 chars).');
    return;
  }

  let [admin] = await db.select().from(users).where(eq(users.email, adminEmail));
  if (!admin) {
    [admin] = await db
      .insert(users)
      .values({
        email: adminEmail,
        name: 'Master Admin',
        mobile: '9000000000',
        passwordHash: hashPassword(adminPassword),
        role: 'master_admin',
        doId: null,
        isActive: true,
      })
      .returning();
    console.log(`Created Master Admin account: ${admin.email}`);
  } else {
    console.log(`Master Admin already exists: ${admin.email}`);
  }

  if (seedDemo) {
    const result = await seedDemoDataset(admin.id, adminPassword);
    console.log(result.message);
  }
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('Seed failed:', err);
    process.exit(1);
  });
