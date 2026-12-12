import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Request } from 'express';
import { AuthenticatedUser } from '../rbac/auth-user.interface';
import { RequirePermissions } from '../rbac/decorators';
import {
  CreateActionItemDto,
  CreateMeetingDto,
  ListMeetingsQueryDto,
  UpdateActionItemDto,
} from './dto/meetings.dto';
import { MeetingsService } from './meetings.service';

@ApiTags('Communication - Meetings')
@ApiBearerAuth()
@Controller('communication/meetings')
export class MeetingsController {
  constructor(private readonly meetingsService: MeetingsService) {}

  @Post()
  @RequirePermissions('meetings:create')
  @ApiOperation({ summary: 'Schedule a meeting (agenda, notes, decisions, participants)' })
  create(
    @Req() req: Request & { user: AuthenticatedUser },
    @Body() dto: CreateMeetingDto,
  ) {
    return this.meetingsService.create(req.user.userId, dto);
  }

  @Get()
  @ApiOperation({ summary: 'List meetings' })
  findAll(@Query() query: ListMeetingsQueryDto) {
    return this.meetingsService.findAll(query);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Get a meeting with its participants and action items' })
  findOne(@Param('id', ParseUUIDPipe) id: string) {
    return this.meetingsService.findById(id);
  }

  @Post(':id/action-items')
  @RequirePermissions('meetings:create')
  @ApiOperation({ summary: 'Add an action item to a meeting, optionally linked to a Dev 2 task' })
  addActionItem(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CreateActionItemDto,
  ) {
    return this.meetingsService.addActionItem(id, dto);
  }

  @Patch('action-items/:actionItemId')
  @RequirePermissions('meetings:create')
  @ApiOperation({ summary: 'Update an action item status or task link' })
  updateActionItem(
    @Param('actionItemId', ParseUUIDPipe) actionItemId: string,
    @Body() dto: UpdateActionItemDto,
  ) {
    return this.meetingsService.updateActionItem(actionItemId, dto);
  }
}
