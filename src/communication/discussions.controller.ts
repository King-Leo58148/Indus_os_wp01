import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Request } from 'express';
import { AuthenticatedUser } from '../rbac/auth-user.interface';
import { RequirePermissions } from '../rbac/decorators';
import { CreateCommentDto, CreateDiscussionDto, ListQueryDto } from './dto/discussions.dto';
import { DiscussionsService } from './discussions.service';

@ApiTags('Communication - Discussions')
@ApiBearerAuth()
@Controller('communication/discussions')
export class DiscussionsController {
  constructor(private readonly discussionsService: DiscussionsService) {}

  @Post()
  @RequirePermissions('discussions:create')
  @ApiOperation({ summary: 'Start a discussion thread' })
  create(
    @Req() req: Request & { user: AuthenticatedUser },
    @Body() dto: CreateDiscussionDto,
  ) {
    return this.discussionsService.create(req.user.userId, dto);
  }

  @Get()
  @ApiOperation({ summary: 'List discussion threads' })
  findAll(@Query() query: ListQueryDto) {
    return this.discussionsService.findAll(query);
  }

  @Post(':id/comments')
  @RequirePermissions('discussions:create')
  @ApiOperation({ summary: 'Add a comment to a discussion thread' })
  addComment(
    @Req() req: Request & { user: AuthenticatedUser },
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CreateCommentDto,
  ) {
    return this.discussionsService.addComment(req.user.userId, id, dto);
  }

  @Get(':id/comments')
  @ApiOperation({ summary: 'List comments on a discussion thread' })
  listComments(@Param('id', ParseUUIDPipe) id: string, @Query() query: ListQueryDto) {
    return this.discussionsService.listComments(id, query);
  }
}
