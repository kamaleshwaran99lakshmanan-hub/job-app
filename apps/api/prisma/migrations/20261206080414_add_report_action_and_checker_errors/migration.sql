-- AlterTable
ALTER TABLE "risk_reports" ADD COLUMN     "checker_errors" JSONB NOT NULL DEFAULT '[]',
ADD COLUMN     "recommended_action" TEXT NOT NULL DEFAULT '';
