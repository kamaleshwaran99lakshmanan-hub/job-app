import { BadRequestException, Body, Controller, Delete, Get, HttpCode, Param, Post, Res, UseGuards } from '@nestjs/common';
import {
  AddCompanyRequestSchema,
  type CompanyItem,
  type CompanyListResponse,
  type ScrapeTriggerResponse,
  type UnlinkCompanyResponse,
} from '@job-assistant/shared';
import type { AuthUser } from '../auth/auth.types';
import { CurrentUser, JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CompaniesService } from './companies.service';

@Controller('companies')
@UseGuards(JwtAuthGuard)
export class CompaniesController {
  constructor(private readonly companies: CompaniesService) {}

  @Get()
  list(@CurrentUser() user: AuthUser): Promise<CompanyListResponse> {
    return this.companies.list(user.id);
  }

  /** 201 when the company is newly linked to the caller, 200 when they already targeted it. */
  @Post()
  async add(
    @CurrentUser() user: AuthUser,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: { status(code: number): unknown },
  ): Promise<CompanyItem> {
    const parsed = AddCompanyRequestSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({
        message: 'Invalid company',
        issues: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
      });
    }
    const { item, created } = await this.companies.add(user.id, parsed.data);
    res.status(created ? 201 : 200);
    return item;
  }

  @Delete(':id')
  async remove(@CurrentUser() user: AuthUser, @Param('id') id: string): Promise<UnlinkCompanyResponse> {
    await this.companies.unlink(user.id, id);
    return { unlinked: true, companyId: id };
  }

  /** Queues an immediate feed scrape for one of the caller's companies. */
  @Post(':id/scrape')
  @HttpCode(202)
  scrape(@CurrentUser() user: AuthUser, @Param('id') id: string): Promise<ScrapeTriggerResponse> {
    return this.companies.triggerScrape(user.id, id);
  }
}
