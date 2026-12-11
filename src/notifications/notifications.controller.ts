import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Request } from 'express';
import { AuthenticatedUser } from '../rbac/auth-user.interface';
import { UsersService } from '../users/users.service';
import { ListNotificationsQueryDto, NotificationPreferencesDto } from './dto/notifications.dto';
import { NotificationsService } from './notifications.service';

@ApiTags('Notifications')
@ApiBearerAuth()
@Controller('notifications')
export class NotificationsController {
  constructor(
    private readonly notificationsService: NotificationsService,
    private readonly usersService: UsersService,
  ) {}

  @Get()
  @ApiOperation({ summary: "List the authenticated user's notifications" })
  getAll(
    @Req() req: Request & { user: AuthenticatedUser },
    @Query() query: ListNotificationsQueryDto,
  ) {
    return this.notificationsService.findForUser(req.user.userId, query);
  }

  @Patch('preferences')
  @ApiOperation({ summary: 'Mute/unmute notification categories' })
  updatePreferences(
    @Req() req: Request & { user: AuthenticatedUser },
    @Body() dto: NotificationPreferencesDto,
  ) {
    return this.usersService.updateNotificationPreferences(req.user.userId, dto);
  }

  @Patch(':id/read')
  @ApiOperation({ summary: 'Mark a notification as read' })
  markRead(@Req() req: Request & { user: AuthenticatedUser }, @Param('id', ParseUUIDPipe) id: string) {
    return this.notificationsService.markRead(req.user.userId, id).then(() => ({ success: true }));
  }
}
