import { CrmWhatsAppController } from './crm/crm-whatsapp.controller.js';
import { CrmWhatsAppService } from './crm/crm-whatsapp.service.js';
import { CrmInboxService } from './crm/crm-inbox.service.js';
import { CrmWebhookService } from './crm/crm-webhook.service.js';
import { TemplateLibraryController } from './channels/template-library.controller.js';
import { TemplateLibraryService } from './channels/template-library.service.js';
import {
  Inject,
  Injectable,
  Module,
  type DynamicModule,
  type OnModuleDestroy,
} from '@nestjs/common';
import argon2 from 'argon2';
import type { Pool } from 'pg';
import type { ApiConfig } from './config.js';
import { canonicalHasher } from './auth/password-canonical.js';
import { AuthController } from './auth/auth.controller.js';
import { AuthRateLimiter } from './auth/auth-rate-limiter.js';
import { AuthService } from './auth/auth.service.js';
import type { RecoveryDeliveryPort } from './auth/recovery-delivery.js';
import { RecoveryService } from './auth/recovery.service.js';
import { AuthorizationService } from './authorization/authorization.service.js';
import { HealthController } from './health/health.controller.js';
import { HealthService } from './health/health.service.js';
import { LoggingEmailProvider, unconfiguredEmailProvider } from './email/email-provider.port.js';
import type { EmailProviderPort } from './email/email-provider.port.js';
import { ResendEmailProvider } from './email/resend.provider.js';
import { SmtpEmailProvider } from './email/smtp.provider.js';
import { EmailOutboxService } from './email/email-outbox.service.js';
import { OutboxInvitationDelivery, OutboxRecoveryDelivery } from './email/outbox-delivery.js';
import { unconfiguredBroker } from './broker/broker.port.js';
import type { BrokerPort } from './broker/broker.port.js';
import { BrokerRelayService } from './broker/relay.service.js';
import { ChannelController } from './channels/channel.controller.js';
import { ChannelAppController } from './channels/channel-app.controller.js';
import { ChannelAppService } from './channels/channel-app.service.js';
import { ChannelService } from './channels/channel.service.js';
import { unconfiguredTransport } from './channels/channel-transport.js';
import { withOwnChannels } from './channels/custom-channel.transport.js';
import { MetaWhatsAppTransport } from './channels/meta-whatsapp.transport.js';
import type { ChannelTransportPort } from './channels/channel-transport.js';
import { ChannelCredentialService } from './channels/credential.service.js';
import { InboundMediaService } from './channels/inbound-media.service.js';
import { ChannelIngressController } from './channels/ingress.controller.js';
import { ChannelDispatcherService } from './channels/dispatcher.service.js';
import { ChannelIngressService } from './channels/ingress.service.js';
import { OutboundController } from './channels/outbound.controller.js';
import { OutboundService } from './channels/outbound.service.js';
import { SelfHostedIngressService } from './channels/self-hosted-ingress.service.js';
import { ChannelNormalizationService } from './channels/normalization.service.js';
import { ContactController } from './contacts/contact.controller.js';
import { ContactService } from './contacts/contact.service.js';
import { ConversationController } from './conversations/conversation.controller.js';
import { ConversationService } from './conversations/conversation.service.js';
import { LifecycleService } from './conversations/lifecycle.service.js';
import { NoteService } from './conversations/note.service.js';
import { RoutingService } from './conversations/routing.service.js';
import { RealtimeController } from './realtime/realtime.controller.js';
import { RealtimeService } from './realtime/realtime.service.js';
import { NotificationController } from './notifications/notification.controller.js';
import { NotificationService } from './notifications/notification.service.js';
import { NotificationDeviceService } from './notifications/device.service.js';
import { PushOutboxService } from './notifications/push-outbox.service.js';
import { PermissionController } from './authorization/permission.controller.js';
import { PermissionService } from './authorization/permission.service.js';
import { IdempotencyService } from './idempotency/idempotency.service.js';
import { InstanceController } from './instance/instance.controller.js';
import { InstanceService } from './instance/instance.service.js';
import { MembershipController } from './memberships/membership.controller.js';
import { InvitationController } from './people/invitation.controller.js';
import type { InvitationDeliveryPort } from './people/invitation-delivery.js';
import { InvitationService } from './people/invitation.service.js';
import { PeopleController } from './people/people.controller.js';
import { PeopleService } from './people/people.service.js';
import { MembershipService } from './memberships/membership.service.js';
import { MetadataController } from './metadata/metadata.controller.js';
import { MetadataService } from './metadata/metadata.service.js';
import { CampaignController } from './campaigns/campaign.controller.js';
import { CampaignService } from './campaigns/campaign.service.js';
import { CampaignLeadImportService } from './campaigns/campaign-lead-import.service.js';
import { CampaignPlannerService } from './campaigns/campaign-planner.service.js';
import { MetaWhatsAppSpendService } from './campaigns/meta-whatsapp-spend.service.js';
import { CampaignReportingService } from './campaigns/reporting.service.js';
import { OperationalReportingService } from './campaigns/operational-report.service.js';
import { AssignmentReportService } from './campaigns/assignment-report.service.js';
import { LifecycleReportService } from './campaigns/lifecycle-report.service.js';
import { TeamReportService } from './campaigns/team-report.service.js';
import { CampaignReportExportService } from './campaigns/report-export.service.js';
import { QuickReplyController } from './quick-replies/quick-reply.controller.js';
import { QuickReplyService } from './quick-replies/quick-reply.service.js';
import { SegmentController } from './segments/segment.controller.js';
import { SegmentService } from './segments/segment.service.js';
import { AutomationController } from './automations/automation.controller.js';
import { AutomationService } from './automations/automation.service.js';
import { AutomationEventService } from './automations/automation-event.service.js';
import { AutomationRunnerService } from './automations/automation-runner.service.js';
import {
  API_CONFIG,
  API_POOL,
  BROKER,
  CHANNEL_TRANSPORT,
  EMAIL_PROVIDER,
  INVITATION_DELIVERY,
  PASSWORD_HASHER,
  RECOVERY_DELIVERY,
  type PasswordHasher,
} from './tokens.js';

@Injectable()
class PoolLifecycle implements OnModuleDestroy {
  constructor(@Inject(API_POOL) private readonly pool: Pool) {}

  async onModuleDestroy(): Promise<void> {
    await this.pool.end();
  }
}

const ARGON2ID_HASHER: PasswordHasher = {
  hash(plaintext) {
    return argon2.hash(plaintext, {
      type: argon2.argon2id,
      memoryCost: 19_456,
      timeCost: 2,
      parallelism: 1,
    });
  },
  verify(hash, plaintext) {
    return argon2.verify(hash, plaintext);
  },
};

@Module({})
export class ApiModule {
  static register(
    config: ApiConfig,
    pool: Pool,
    adapters: {
      readonly recoveryDelivery?: RecoveryDeliveryPort | undefined;
      readonly invitationDelivery?: InvitationDeliveryPort | undefined;
      readonly channelTransport?: ChannelTransportPort | undefined;
      readonly broker?: BrokerPort | undefined;
      readonly emailProvider?: EmailProviderPort | undefined;
    } = {},
  ): DynamicModule {
    return {
      module: ApiModule,
      controllers: [
        HealthController,
        InstanceController,
        AuthController,
        MembershipController,
        PermissionController,
        InvitationController,
        PeopleController,
        ChannelController,
        TemplateLibraryController,
        ChannelAppController,
        ChannelIngressController,
        OutboundController,
        CrmWhatsAppController,
        ConversationController,
        ContactController,
        MetadataController,
        CampaignController,
        RealtimeController,
        NotificationController,
        QuickReplyController,
        SegmentController,
        AutomationController,
      ],
      providers: [
        { provide: API_CONFIG, useValue: config },
        { provide: API_POOL, useValue: pool },
        { provide: PASSWORD_HASHER, useValue: canonicalHasher(ARGON2ID_HASHER) },
        // Email leaves this process through one door: a row in
        // `email_deliveries`, written on the caller's transaction. The provider
        // is reached only by the worker that drains that table, so no request
        // path can ever block on, or fail because of, a third party.
        //
        // Only worker-integration may receive a sending provider. Every other
        // role gets the explicit refusing adapter, so provider configuration
        // cannot take core HTTP or unrelated workers offline.
        { provide: EMAIL_PROVIDER, useValue: adapters.emailProvider ?? emailProviderFor(config) },
        // The overrides exist so a test can observe a delivery without a table.
        // Nothing in production supplies them: `startApi` passes no adapters.
        adapters.recoveryDelivery === undefined
          ? { provide: RECOVERY_DELIVERY, useClass: OutboxRecoveryDelivery }
          : { provide: RECOVERY_DELIVERY, useValue: adapters.recoveryDelivery },
        adapters.invitationDelivery === undefined
          ? { provide: INVITATION_DELIVERY, useClass: OutboxInvitationDelivery }
          : { provide: INVITATION_DELIVERY, useValue: adapters.invitationDelivery },
        // The provider transport, chosen by configuration. `none` is still the
        // default and still refuses every send and every connection test with a
        // typed reason rather than pretending to succeed — but `meta` is now a
        // real WhatsApp Cloud API adapter rather than a thing that did not
        // exist.
        {
          provide: CHANNEL_TRANSPORT,
          useValue: adapters.channelTransport ?? channelTransportFor(config),
        },
        // No durable broker is configured. The default refuses every publish,
        // so the outbox grows visibly rather than a queue silently becoming an
        // array that loses everything on restart.
        { provide: BROKER, useValue: adapters.broker ?? unconfiguredBroker },
        HealthService,
        IdempotencyService,
        InstanceService,
        AuthRateLimiter,
        AuthService,
        AuthorizationService,
        RecoveryService,
        InvitationService,
        PeopleService,
        ChannelCredentialService,
        InboundMediaService,
        ChannelService,
        TemplateLibraryService,
        ChannelAppService,
        ChannelIngressService,
        SelfHostedIngressService,
        BrokerRelayService,
        RealtimeService,
        NotificationService,
        NotificationDeviceService,
        PushOutboxService,
        ContactService,
        MetadataService,
        CampaignService,
        CampaignLeadImportService,
        CampaignPlannerService,
        CampaignReportingService,
        MetaWhatsAppSpendService,
        OperationalReportingService,
        AssignmentReportService,
        LifecycleReportService,
        TeamReportService,
        CampaignReportExportService,
        ConversationService,
        LifecycleService,
        RoutingService,
        NoteService,
        ChannelNormalizationService,
        ChannelDispatcherService,
        OutboundService,
        CrmWhatsAppService,
        CrmInboxService,
        CrmWebhookService,
        MembershipService,
        PermissionService,
        QuickReplyService,
        SegmentService,
        AutomationService,
        AutomationEventService,
        AutomationRunnerService,
        EmailOutboxService,
        PoolLifecycle,
      ],
    };
  }
}

/**
 * Which email transport this installation uses.
 *
 * The config parser permits `logging` only for a non-production integration
 * worker. `disabled` binds a typed refusal and never reports a synthetic send.
 */
export function emailProviderFor(config: ApiConfig): EmailProviderPort {
  if (config.email.provider === 'resend') {
    return new ResendEmailProvider({
      apiKey: config.email.resendApiKey,
      from: config.email.from,
    });
  }
  if (config.email.provider === 'smtp') {
    return new SmtpEmailProvider({
      host: config.email.smtp.host,
      port: config.email.smtp.port,
      secure: config.email.smtp.secure,
      username: config.email.smtp.username,
      password: config.email.smtp.password,
      from: config.email.from,
    });
  }
  return config.email.provider === 'logging' &&
    config.email.from === '' &&
    config.email.resendApiKey === '' &&
    config.email.smtp.host === '' &&
    config.email.smtp.port === 0 &&
    config.email.smtp.username === '' &&
    config.email.smtp.password === ''
    ? new LoggingEmailProvider()
    : unconfiguredEmailProvider;
}

/**
 * Which provider transport carries outbound channel messages.
 *
 * The Meta adapter is constructed with no credentials: a WhatsApp access token
 * belongs to a *connection*, is sealed per tenant by `ChannelCredentialService`,
 * and is opened inside the dispatch transaction and handed to `send` as an
 * argument. Nothing provider-shaped lives in installation configuration except
 * the choice of adapter itself.
 */
export function channelTransportFor(config: ApiConfig): ChannelTransportPort {
  return withOwnChannels(config.channelTransport === 'meta' ? new MetaWhatsAppTransport() : unconfiguredTransport);
}
