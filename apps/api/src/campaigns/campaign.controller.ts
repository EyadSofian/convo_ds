import { Body, Controller, Delete, Get, Header, Headers, HttpCode, Inject, Param, Patch, Post, Query, Req, Res } from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { AuthService } from '../auth/auth.service.js';
import { ApiHttpError } from '../http-error.js';
import { pageEnvelope } from '../pagination.js';
import { parseAudiencePreview, parseCampaignClone, parseCampaignControl, parseCampaignDraft, parseCampaignExport, parseCampaignLaunch, parseCampaignRetry, parseCampaignTestSend, parseCampaignUpdate, parseReportFilters, parseTestRecipient } from './campaign-request.js';
import { CampaignReportExportService } from './report-export.service.js';
import { CampaignService } from './campaign.service.js';
import { MetaWhatsAppSpendService } from './meta-whatsapp-spend.service.js';
import { CampaignReportingService } from './reporting.service.js';
import { OperationalReportingService, parseOperationalReportFilters } from './operational-report.service.js';
import { AssignmentReportService, parseAssignmentReportQuery } from './assignment-report.service.js';
import { LifecycleReportService } from './lifecycle-report.service.js';
import { TeamReportService } from './team-report.service.js';
import { CampaignLeadImportService, parseLeadImport, parseLeadOutcome } from './campaign-lead-import.service.js';

@Controller()
export class CampaignController {
  constructor(
    @Inject(AuthService) private readonly auth: AuthService,
    @Inject(CampaignService) private readonly campaigns: CampaignService,
    @Inject(MetaWhatsAppSpendService) private readonly metaSpend: MetaWhatsAppSpendService,
    @Inject(CampaignReportingService) private readonly reporting: CampaignReportingService,
    @Inject(OperationalReportingService) private readonly operationalReporting: OperationalReportingService,
    @Inject(AssignmentReportService) private readonly assignments: AssignmentReportService,
    @Inject(LifecycleReportService) private readonly lifecycleReports: LifecycleReportService,
    @Inject(TeamReportService) private readonly teamReports: TeamReportService,
    @Inject(CampaignReportExportService) private readonly exports: CampaignReportExportService,
    @Inject(CampaignLeadImportService) private readonly leadImports: CampaignLeadImportService,
  ) {}

  @Get('tenants/:tenantId/campaigns')
  async list(@Param('tenantId') tenantId: string, @Req() request: FastifyRequest) {
    const session = await this.auth.authenticate(request.headers.cookie);
    return pageEnvelope(await this.campaigns.list(session, tenantId), null, request.id);
  }

  @Get('tenants/:tenantId/campaigns/senders')
  async senders(@Param('tenantId') tenantId: string, @Req() request: FastifyRequest) {
    const session = await this.auth.authenticate(request.headers.cookie);
    return pageEnvelope(await this.campaigns.senders(session, tenantId), null, request.id);
  }

  @Get('tenants/:tenantId/reports/campaigns')
  async report(@Param('tenantId') tenantId: string, @Query() query: unknown, @Req() request: FastifyRequest) {
    const session = await this.auth.authenticate(request.headers.cookie);
    const filters = parseReportFilters(query);
    return { data: await this.reporting.report(session, tenantId, filters), request_id: request.id };
  }

  @Get('tenants/:tenantId/reports/campaigns/meta-spend')
  @Header('Cache-Control', 'private, no-store')
  async whatsappSpend(@Param('tenantId') tenantId: string, @Query() query: unknown, @Req() request: FastifyRequest) {
    const session = await this.auth.authenticate(request.headers.cookie);
    return { data: await this.metaSpend.report(session, tenantId, parseReportFilters(query)), request_id: request.id };
  }

  @Get('tenants/:tenantId/reports/operations')
  async operationsReport(@Param('tenantId') tenantId: string, @Query() query: unknown, @Req() request: FastifyRequest) {
    const session = await this.auth.authenticate(request.headers.cookie);
    return { data: await this.operationalReporting.report(session, tenantId, parseOperationalReportFilters(query)), request_id: request.id };
  }

  @Get('tenants/:tenantId/reports/assignments')
  async assignmentReport(@Param('tenantId') tenantId: string, @Query() query: unknown, @Req() request: FastifyRequest) {
    const session = await this.auth.authenticate(request.headers.cookie);
    const result = await this.assignments.page(session, tenantId, parseAssignmentReportQuery(query));
    return pageEnvelope(result.items, result.nextCursor, request.id);
  }

  @Get('tenants/:tenantId/reports/responses')
  async responseReport(@Param('tenantId') tenantId: string, @Query() query: unknown, @Req() request: FastifyRequest) {
    const session = await this.auth.authenticate(request.headers.cookie);
    const report = await this.lifecycleReports.response(session, tenantId, parseOperationalReportFilters(query));
    return { data: report, request_id: request.id };
  }

  @Get('tenants/:tenantId/reports/resolutions')
  async resolutionReport(@Param('tenantId') tenantId: string, @Query() query: unknown, @Req() request: FastifyRequest) {
    const session = await this.auth.authenticate(request.headers.cookie);
    const report = await this.lifecycleReports.resolution(session, tenantId, parseOperationalReportFilters(query));
    return { data: report, request_id: request.id };
  }

  @Get('tenants/:tenantId/reports/teams')
  async teamReport(@Param('tenantId') tenantId: string, @Query() query: unknown, @Req() request: FastifyRequest) {
    const session = await this.auth.authenticate(request.headers.cookie);
    const report = await this.teamReports.report(session, tenantId, parseOperationalReportFilters(query));
    return { data: report, request_id: request.id };
  }

  @Post('tenants/:tenantId/reports/campaigns/exports')
  async createExport(
    @Param('tenantId') tenantId: string, @Body() body: unknown,
    @Headers('x-csrf-token') csrf: string | string[] | undefined,
    @Headers('idempotency-key') key: string | string[] | undefined,
    @Req() request: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    const session = await this.mutating(request, csrf);
    if (typeof key !== 'string' || key.trim() === '') throw new ApiHttpError(400, 'idempotency_key_required', 'Provide an Idempotency-Key header.');
    reply.code(202);
    return { data: await this.exports.create(session, tenantId, parseCampaignExport(body), body, key), request_id: request.id };
  }

  @Get('tenants/:tenantId/reports/campaigns/exports/:exportId')
  async exportStatus(@Param('tenantId') tenantId: string, @Param('exportId') exportId: string, @Req() request: FastifyRequest) {
    const session = await this.auth.authenticate(request.headers.cookie);
    return { data: await this.exports.status(session, tenantId, exportId), request_id: request.id };
  }

  @Get('tenants/:tenantId/reports/campaigns/exports/:exportId/content')
  async exportContent(
    @Param('tenantId') tenantId: string, @Param('exportId') exportId: string,
    @Req() request: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    const session = await this.auth.authenticate(request.headers.cookie);
    const file = await this.exports.content(session, tenantId, exportId);
    reply.header('content-type', 'text/csv; charset=utf-8');
    reply.header('content-disposition', `attachment; filename="${file.filename}"`);
    reply.header('x-content-sha256', file.sha256);
    return file.content;
  }

  @Post('tenants/:tenantId/campaigns')
  async create(
    @Param('tenantId') tenantId: string, @Body() body: unknown,
    @Headers('x-csrf-token') csrf: string | string[] | undefined,
    @Headers('idempotency-key') key: string | string[] | undefined,
    @Req() request: FastifyRequest, @Res() reply: FastifyReply,
  ): Promise<void> {
    const session = await this.mutating(request, csrf);
    const value = await this.campaigns.create(session, tenantId, parseCampaignDraft(body), body, requireKey(key));
    await reply.status(201).send({ data: value, request_id: request.id });
  }

  /**
   * Counts who a filter would reach on a channel without freezing anything.
   * A `POST` because the filter is a body, not because anything changes; CSRF
   * still applies so a third-party page cannot probe the directory.
   */
  @Post('tenants/:tenantId/campaigns/audience-preview')
  @HttpCode(200)
  async previewAudience(@Param('tenantId') tenantId: string, @Body() body: unknown,
    @Headers('x-csrf-token') csrf: string | string[] | undefined, @Req() request: FastifyRequest) {
    const session = await this.mutating(request, csrf);
    return { data: await this.campaigns.previewAudience(session, tenantId, parseAudiencePreview(body)), request_id: request.id };
  }

  @Post('tenants/:tenantId/campaigns/lead-import-preview')
  @HttpCode(200)
  async previewLeads(@Param('tenantId') tenantId: string, @Body() body: unknown,
    @Headers('x-csrf-token') csrf: string | string[] | undefined, @Req() request: FastifyRequest) {
    const session = await this.mutating(request, csrf);
    return { data: await this.leadImports.preview(session, tenantId, parseLeadImport(body)), request_id: request.id };
  }

  @Post('tenants/:tenantId/campaigns/:campaignId/leads/import')
  async importLeads(@Param('tenantId') tenantId: string, @Param('campaignId') campaignId: string,
    @Body() body: unknown, @Headers('x-csrf-token') csrf: string | string[] | undefined,
    @Req() request: FastifyRequest) {
    const session = await this.mutating(request, csrf);
    return { data: await this.leadImports.commit(session, tenantId, campaignId, parseLeadImport(body)), request_id: request.id };
  }

  @Get('tenants/:tenantId/campaigns/:campaignId/leads')
  async campaignLeads(@Param('tenantId') tenantId: string, @Param('campaignId') campaignId: string,
    @Req() request: FastifyRequest) {
    const session = await this.auth.authenticate(request.headers.cookie);
    return pageEnvelope(await this.leadImports.listLeads(session, tenantId, campaignId), null, request.id);
  }

  @Patch('tenants/:tenantId/campaigns/:campaignId/leads/:leadId')
  async updateLeadOutcome(@Param('tenantId') tenantId: string, @Param('campaignId') campaignId: string,
    @Param('leadId') leadId: string, @Body() body: unknown,
    @Headers('x-csrf-token') csrf: string | string[] | undefined, @Req() request: FastifyRequest) {
    const session = await this.mutating(request, csrf);
    return { data: await this.leadImports.updateOutcome(session, tenantId, campaignId, leadId, parseLeadOutcome(body)), request_id: request.id };
  }

  @Post('tenants/:tenantId/campaigns/:campaignId/validate')
  async validate(@Param('tenantId') tenantId: string, @Param('campaignId') campaignId: string,
    @Headers('x-csrf-token') csrf: string | string[] | undefined, @Req() request: FastifyRequest) {
    const session = await this.mutating(request, csrf);
    return { data: await this.campaigns.validate(session, tenantId, campaignId), request_id: request.id };
  }

  @Patch('tenants/:tenantId/campaigns/:campaignId')
  async update(
    @Param('tenantId') tenantId: string, @Param('campaignId') campaignId: string, @Body() body: unknown,
    @Headers('x-csrf-token') csrf: string | string[] | undefined,
    @Headers('idempotency-key') key: string | string[] | undefined,
    @Req() request: FastifyRequest,
  ) {
    const session = await this.mutating(request, csrf);
    return { data: await this.campaigns.update(session, tenantId, campaignId, parseCampaignUpdate(body), body, requireKey(key)), request_id: request.id };
  }

  @Post('tenants/:tenantId/campaigns/:campaignId/approve')
  async approve(@Param('tenantId') tenantId: string, @Param('campaignId') campaignId: string,
    @Headers('x-csrf-token') csrf: string | string[] | undefined, @Req() request: FastifyRequest) {
    const session = await this.mutating(request, csrf);
    return { data: await this.campaigns.approve(session, tenantId, campaignId), request_id: request.id };
  }

  @Post('tenants/:tenantId/campaigns/:campaignId/test-send')
  async testSend(
    @Param('tenantId') tenantId: string, @Param('campaignId') campaignId: string, @Body() body: unknown,
    @Headers('x-csrf-token') csrf: string | string[] | undefined,
    @Headers('idempotency-key') key: string | string[] | undefined,
    @Req() request: FastifyRequest, @Res() reply: FastifyReply,
  ): Promise<void> {
    const session = await this.mutating(request, csrf);
    const value = await this.campaigns.testSend(session, tenantId, campaignId, parseCampaignTestSend(body), body, requireKey(key));
    await reply.status(202).send({ data: value, request_id: request.id });
  }

  @Get('tenants/:tenantId/channels/:connectionId/test-recipients')
  async testRecipients(
    @Param('tenantId') tenantId: string, @Param('connectionId') connectionId: string,
    @Req() request: FastifyRequest,
  ) {
    const session = await this.auth.authenticate(request.headers.cookie);
    return pageEnvelope(await this.campaigns.listTestRecipients(session, tenantId, connectionId), null, request.id);
  }

  @Post('tenants/:tenantId/channels/:connectionId/test-recipients')
  async authorizeTestRecipient(
    @Param('tenantId') tenantId: string, @Param('connectionId') connectionId: string, @Body() body: unknown,
    @Headers('x-csrf-token') csrf: string | string[] | undefined,
    @Req() request: FastifyRequest, @Res() reply: FastifyReply,
  ): Promise<void> {
    const session = await this.mutating(request, csrf);
    const value = await this.campaigns.authorizeTestRecipient(session, tenantId, connectionId, parseTestRecipient(body));
    await reply.status(201).send({ data: value, request_id: request.id });
  }

  @Delete('tenants/:tenantId/channels/:connectionId/test-recipients/:authorizationId')
  async revokeTestRecipient(
    @Param('tenantId') tenantId: string, @Param('connectionId') connectionId: string,
    @Param('authorizationId') authorizationId: string,
    @Headers('x-csrf-token') csrf: string | string[] | undefined,
    @Req() request: FastifyRequest, @Res() reply: FastifyReply,
  ): Promise<void> {
    const session = await this.mutating(request, csrf);
    await this.campaigns.revokeTestRecipient(session, tenantId, connectionId, authorizationId);
    await reply.status(204).send();
  }

  @Post('tenants/:tenantId/campaigns/:campaignId/launch')
  async launch(
    @Param('tenantId') tenantId: string, @Param('campaignId') campaignId: string, @Body() body: unknown,
    @Headers('x-csrf-token') csrf: string | string[] | undefined,
    @Headers('idempotency-key') key: string | string[] | undefined,
    @Req() request: FastifyRequest, @Res() reply: FastifyReply,
  ): Promise<void> {
    const session = await this.mutating(request, csrf);
    const choice = parseCampaignLaunch(body);
    const value = await this.campaigns.launch(session, tenantId, campaignId, choice.scheduledFor, body, requireKey(key));
    await reply.status(202).send({ data: value, request_id: request.id });
  }

  @Post('tenants/:tenantId/campaigns/:campaignId/control')
  async control(@Param('tenantId') tenantId: string, @Param('campaignId') campaignId: string, @Body() body: unknown,
    @Headers('x-csrf-token') csrf: string | string[] | undefined, @Req() request: FastifyRequest) {
    const session = await this.mutating(request, csrf);
    return { data: await this.campaigns.control(session, tenantId, campaignId, parseCampaignControl(body)), request_id: request.id };
  }

  @Post('tenants/:tenantId/campaigns/:campaignId/retry')
  async retryFailures(
    @Param('tenantId') tenantId: string, @Param('campaignId') campaignId: string, @Body() body: unknown,
    @Headers('x-csrf-token') csrf: string | string[] | undefined,
    @Headers('idempotency-key') key: string | string[] | undefined,
    @Req() request: FastifyRequest, @Res() reply: FastifyReply,
  ): Promise<void> {
    const session = await this.mutating(request, csrf);
    const retry = parseCampaignRetry(body);
    const value = await this.campaigns.retryFailures(session, tenantId, campaignId, retry, requireKey(key));
    await reply.status(202).send({ data: value, request_id: request.id });
  }

  @Post('tenants/:tenantId/campaigns/:campaignId/clone')
  async clone(
    @Param('tenantId') tenantId: string, @Param('campaignId') campaignId: string, @Body() body: unknown,
    @Headers('x-csrf-token') csrf: string | string[] | undefined,
    @Headers('idempotency-key') key: string | string[] | undefined,
    @Req() request: FastifyRequest, @Res() reply: FastifyReply,
  ): Promise<void> {
    const session = await this.mutating(request, csrf);
    const value = await this.campaigns.clone(session, tenantId, campaignId, parseCampaignClone(body).name, body, requireKey(key));
    await reply.status(201).send({ data: value, request_id: request.id });
  }

  @Get('tenants/:tenantId/campaigns/:campaignId/recipients')
  async recipients(@Param('tenantId') tenantId: string, @Param('campaignId') campaignId: string, @Req() request: FastifyRequest) {
    const session = await this.auth.authenticate(request.headers.cookie);
    return pageEnvelope(await this.campaigns.recipients(session, tenantId, campaignId), null, request.id);
  }

  private async mutating(request: FastifyRequest, csrf: string | string[] | undefined) {
    const session = await this.auth.authenticate(request.headers.cookie);
    this.auth.requireCsrf(session, request.headers.cookie, csrf);
    return session;
  }
}

function requireKey(value: string | string[] | undefined): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new ApiHttpError(400, 'idempotency_key_required', 'An Idempotency-Key header is required.');
  }
  return value.trim();
}
