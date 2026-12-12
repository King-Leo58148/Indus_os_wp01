import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Request } from 'express';
import { AuthenticatedUser } from '../rbac/auth-user.interface';
import { RequirePermissions } from '../rbac/decorators';
import { AnnouncementsService } from './announcements.service';
import { CreateAnnouncementDto, ListAnnouncementsQueryDto } from './dto/announcements.dto';

@ApiTags('Communication - Announcements')
@ApiBearerAuth()
@Controller('communication/announcements')
export class AnnouncementsController {
  constructor(private readonly announcementsService: AnnouncementsService) {}

  @Post()
  @RequirePermissions('announcements:create')
  @ApiOperation({ summary: 'Publish an announcement' })
  create(
    @Req() req: Request & { user: AuthenticatedUser },
    @Body() dto: CreateAnnouncementDto,
  ) {
    return this.announcementsService.create(req.user.userId, dto);
  }

  @Get()
  @ApiOperation({ summary: 'List announcements' })
  findAll(@Query() query: ListAnnouncementsQueryDto) {
    return this.announcementsService.findAll(query);
  }

  @Post(':id/acknowledge')
  @ApiOperation({ summary: 'Record the caller has read an announcement (idempotent)' })
  acknowledge(
    @Req() req: Request & { user: AuthenticatedUser },
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.announcementsService.acknowledge(req.user.userId, id);
  }
}
