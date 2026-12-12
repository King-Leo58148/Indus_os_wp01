import { Module } from '@nestjs/common';
import { AnnouncementsController } from './announcements.controller';
import { AnnouncementsService } from './announcements.service';
import { DiscussionsController } from './discussions.controller';
import { DiscussionsService } from './discussions.service';
import { MeetingsController } from './meetings.controller';
import { MeetingsService } from './meetings.service';

@Module({
  controllers: [AnnouncementsController, DiscussionsController, MeetingsController],
  providers: [AnnouncementsService, DiscussionsService, MeetingsService],
})
export class CommunicationModule {}
