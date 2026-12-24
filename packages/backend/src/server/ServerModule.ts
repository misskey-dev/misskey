/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { Module } from '@nestjs/common';
import { ServerRepositoryModule } from '@/models/ServerRepositoryModule.js';
import { CoreModule } from '@/core/CoreModule.js';
import { AccountUpdateService } from '@/core/AccountUpdateService.js';
import { AchievementService } from '@/core/AchievementService.js';
import { CaptchaService } from '@/core/CaptchaService.js';
import { ChannelFollowingService } from '@/core/ChannelFollowingService.js';
import { ChatService } from '@/core/ChatService.js';
import { ClipService } from '@/core/ClipService.js';
import { DeleteAccountService } from '@/core/DeleteAccountService.js';
import { FanoutTimelineEndpointService } from '@/core/FanoutTimelineEndpointService.js';
import { FlashService } from '@/core/FlashService.js';
import { NoteDraftService } from '@/core/NoteDraftService.js';
import { RegistryApiService } from '@/core/RegistryApiService.js';
import { ReversiService } from '@/core/ReversiService.js';
import { SignupService } from '@/core/SignupService.js';
import { UserAuthService } from '@/core/UserAuthService.js';
import { UserRenoteMutingService } from '@/core/UserRenoteMutingService.js';
import { UserSearchService } from '@/core/UserSearchService.js';
import { UserService } from '@/core/UserService.js';
import { UserSuspendService } from '@/core/UserSuspendService.js';
import { WebAuthnService } from '@/core/WebAuthnService.js';
import { WebhookTestService } from '@/core/WebhookTestService.js';

import { AbuseReportNotificationRecipientEntityService } from '@/core/entities/AbuseReportNotificationRecipientEntityService.js';
import { AbuseUserReportEntityService } from '@/core/entities/AbuseUserReportEntityService.js';
import { AntennaEntityService } from '@/core/entities/AntennaEntityService.js';
import { AppEntityService } from '@/core/entities/AppEntityService.js';
import { AuthSessionEntityService } from '@/core/entities/AuthSessionEntityService.js';
import { BlockingEntityService } from '@/core/entities/BlockingEntityService.js';
import { ChannelEntityService } from '@/core/entities/ChannelEntityService.js';
import { ChatEntityService } from '@/core/entities/ChatEntityService.js';
import { ClipEntityService } from '@/core/entities/ClipEntityService.js';
import { FlashEntityService } from '@/core/entities/FlashEntityService.js';
import { FlashLikeEntityService } from '@/core/entities/FlashLikeEntityService.js';
import { FollowRequestEntityService } from '@/core/entities/FollowRequestEntityService.js';
import { FollowingEntityService } from '@/core/entities/FollowingEntityService.js';
import { GalleryLikeEntityService } from '@/core/entities/GalleryLikeEntityService.js';
import { GalleryPostEntityService } from '@/core/entities/GalleryPostEntityService.js';
import { HashtagEntityService } from '@/core/entities/HashtagEntityService.js';
import { InstanceEntityService } from '@/core/entities/InstanceEntityService.js';
import { InviteCodeEntityService } from '@/core/entities/InviteCodeEntityService.js';
import { MetaEntityService } from '@/core/entities/MetaEntityService.js';
import { ModerationLogEntityService } from '@/core/entities/ModerationLogEntityService.js';
import { MutingEntityService } from '@/core/entities/MutingEntityService.js';
import { NoteDraftEntityService } from '@/core/entities/NoteDraftEntityService.js';
import { NoteFavoriteEntityService } from '@/core/entities/NoteFavoriteEntityService.js';
import { NoteReactionEntityService } from '@/core/entities/NoteReactionEntityService.js';
import { PageLikeEntityService } from '@/core/entities/PageLikeEntityService.js';
import { RenoteMutingEntityService } from '@/core/entities/RenoteMutingEntityService.js';
import { ReversiGameEntityService } from '@/core/entities/ReversiGameEntityService.js';
import { SigninEntityService } from '@/core/entities/SigninEntityService.js';
import { SystemWebhookEntityService } from '@/core/entities/SystemWebhookEntityService.js';
import { UserListEntityService } from '@/core/entities/UserListEntityService.js';

import { ApiCallService } from './api/ApiCallService.js';
import { FileServerService } from './FileServerService.js';
import { HealthServerService } from './HealthServerService.js';
import { NodeinfoServerService } from './NodeinfoServerService.js';
import { ServerService } from './ServerService.js';
import { WellKnownServerService } from './WellKnownServerService.js';
import { GetterService } from './api/GetterService.js';
import { ActivityPubServerService } from './ActivityPubServerService.js';
import { ApiLoggerService } from './api/ApiLoggerService.js';
import { ApiServerService } from './api/ApiServerService.js';
import { AuthenticateService } from './api/AuthenticateService.js';
import { RateLimiterService } from './api/RateLimiterService.js';
import { SigninApiService } from './api/SigninApiService.js';
import { SigninService } from './api/SigninService.js';
import { SignupApiService } from './api/SignupApiService.js';
import { StreamingApiServerService } from './api/StreamingApiServerService.js';
import { OpenApiServerService } from './api/openapi/OpenApiServerService.js';
import { ClientServerService } from './web/ClientServerService.js';
import { HtmlTemplateService } from './web/HtmlTemplateService.js';
import { FeedService } from './web/FeedService.js';
import { UrlPreviewService } from './web/UrlPreviewService.js';
import { ClientLoggerService } from './web/ClientLoggerService.js';
import { OAuth2ProviderService } from './oauth/OAuth2ProviderService.js';

import MainStreamConnection from '@/server/api/stream/Connection.js';
import { MainChannel } from './api/stream/channels/main.js';
import { AdminChannel } from './api/stream/channels/admin.js';
import { AntennaChannel } from './api/stream/channels/antenna.js';
import { ChannelChannel } from './api/stream/channels/channel.js';
import { ClipChannel } from './api/stream/channels/clip.js';
import { DriveChannel } from './api/stream/channels/drive.js';
import { GlobalTimelineChannel } from './api/stream/channels/global-timeline.js';
import { HashtagChannel } from './api/stream/channels/hashtag.js';
import { HomeTimelineChannel } from './api/stream/channels/home-timeline.js';
import { HybridTimelineChannel } from './api/stream/channels/hybrid-timeline.js';
import { LocalTimelineChannel } from './api/stream/channels/local-timeline.js';
import { QueueStatsChannel } from './api/stream/channels/queue-stats.js';
import { ServerStatsChannel } from './api/stream/channels/server-stats.js';
import { UserListChannel } from './api/stream/channels/user-list.js';
import { RoleTimelineChannel } from './api/stream/channels/role-timeline.js';
import { ChatUserChannel } from './api/stream/channels/chat-user.js';
import { ChatRoomChannel } from './api/stream/channels/chat-room.js';
import { ReversiChannel } from './api/stream/channels/reversi.js';
import { ReversiGameChannel } from './api/stream/channels/reversi-game.js';
import { NoteStreamingHidingService } from './api/stream/NoteStreamingHidingService.js';
import { SigninWithPasskeyApiService } from './api/SigninWithPasskeyApiService.js';

@Module({
	imports: [
		CoreModule,
		ServerRepositoryModule,
	],
	providers: [
		AccountUpdateService,
		AchievementService,
		CaptchaService,
		ChannelFollowingService,
		ChatService,
		ClipService,
		DeleteAccountService,
		FanoutTimelineEndpointService,
		FlashService,
		NoteDraftService,
		RegistryApiService,
		ReversiService,
		SignupService,
		UserAuthService,
		UserRenoteMutingService,
		UserSearchService,
		UserService,
		UserSuspendService,
		WebAuthnService,
		WebhookTestService,

		AbuseReportNotificationRecipientEntityService,
		AbuseUserReportEntityService,
		AntennaEntityService,
		AppEntityService,
		AuthSessionEntityService,
		BlockingEntityService,
		ChannelEntityService,
		ChatEntityService,
		{ provide: 'ChatEntityService', useExisting: ChatEntityService },
		ClipEntityService,
		FlashEntityService,
		FlashLikeEntityService,
		FollowRequestEntityService,
		FollowingEntityService,
		GalleryLikeEntityService,
		GalleryPostEntityService,
		HashtagEntityService,
		InstanceEntityService,
		InviteCodeEntityService,
		MetaEntityService,
		ModerationLogEntityService,
		MutingEntityService,
		NoteDraftEntityService,
		NoteFavoriteEntityService,
		NoteReactionEntityService,
		PageLikeEntityService,
		RenoteMutingEntityService,
		ReversiGameEntityService,
		SigninEntityService,
		SystemWebhookEntityService,
		UserListEntityService,

		ClientServerService,
		ClientLoggerService,
		HtmlTemplateService,
		FeedService,
		HealthServerService,
		UrlPreviewService,
		ActivityPubServerService,
		FileServerService,
		NodeinfoServerService,
		ServerService,
		WellKnownServerService,
		GetterService,
		MainStreamConnection,
		ApiCallService,
		ApiLoggerService,
		ApiServerService,
		AuthenticateService,
		RateLimiterService,
		SigninApiService,
		SigninWithPasskeyApiService,
		SigninService,
		SignupApiService,
		StreamingApiServerService,
		MainChannel,
		AdminChannel,
		AntennaChannel,
		ChannelChannel,
		ClipChannel,
		DriveChannel,
		GlobalTimelineChannel,
		HashtagChannel,
		RoleTimelineChannel,
		ChatUserChannel,
		ChatRoomChannel,
		ReversiChannel,
		ReversiGameChannel,
		HomeTimelineChannel,
		HybridTimelineChannel,
		LocalTimelineChannel,
		QueueStatsChannel,
		ServerStatsChannel,
		UserListChannel,
		NoteStreamingHidingService,
		OpenApiServerService,
		OAuth2ProviderService,
	],
	exports: [
		ServerService,
	],
})
export class ServerModule {}
