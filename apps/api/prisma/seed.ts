import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../src/generated/prisma/client';
import { config as loadEnv } from 'dotenv';
import path from 'node:path';

loadEnv({ path: path.resolve(__dirname, '../../../.env'), quiet: true });

const connectionString = process.env.DATABASE_URL;
if (!connectionString) throw new Error('DATABASE_URL is required to seed');

const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString }) });

const companies = [
  { name: 'Airbnb', officialDomain: 'airbnb.com', careersUrl: 'https://careers.airbnb.com', atsType: 'GREENHOUSE', atsBoardSlug: 'airbnb' },
  { name: 'Netflix', officialDomain: 'netflix.com', careersUrl: 'https://jobs.netflix.com', atsType: 'LEVER', atsBoardSlug: 'netflix' },
  { name: 'Example Corp', officialDomain: 'example.com', careersUrl: null, atsType: 'UNKNOWN', atsBoardSlug: null },
] as const;

async function main(): Promise<void> {
  const user = await prisma.user.upsert({
    where: { email: 'dev@local.test' },
    update: {},
    create: { email: 'dev@local.test' },
  });

  await prisma.profile.upsert({
    where: { userId: user.id },
    update: {},
    create: { userId: user.id, resumeVersions: [], savedAnswers: {}, targetRoles: [], locations: [] },
  });

  for (const c of companies) {
    const company = await prisma.company.upsert({
      where: { officialDomain: c.officialDomain },
      update: {},
      create: { ...c },
    });
    await prisma.userTargetCompany.upsert({
      where: { userId_companyId: { userId: user.id, companyId: company.id } },
      update: {},
      create: { userId: user.id, companyId: company.id },
    });
  }

  await prisma.domainCache.upsert({
    where: { domain: 'example.com' },
    update: {},
    create: {
      domain: 'example.com',
      ageDays: 9000,
      dmarc: 'v=DMARC1; p=reject',
      flags: [],
      expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
    },
  });

  console.log('Seed complete');
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
