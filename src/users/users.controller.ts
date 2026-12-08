import {
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Req,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Request } from 'express';
import { AuthenticatedUser } from '../rbac/auth-user.interface';
import { RequirePermissions } from '../rbac/decorators';
import { InviteUserDto, UpdateUserStatusDto } from './dto/users.dto';
import { UsersService } from './users.service';

@ApiTags('Users')
@ApiBearerAuth()
@Controller('users')
export class UsersController {
  constructor(private readonly usersService: UsersService) {}

  @Get('me')
  @ApiOperation({ summary: 'Get authenticated user profile and employee linkage' })
  getMe(@Req() req: Request & { user: AuthenticatedUser }) {
    return this.usersService.getMe(req.user.userId);
  }

  @Post('invitations')
  @RequirePermissions('users:invite')
  @ApiOperation({ summary: 'Invite a new employee to Indus OS' })
  inviteUser(
    @Req() req: Request & { user: AuthenticatedUser },
    @Body() dto: InviteUserDto,
  ) {
    return this.usersService.inviteUser(req.user.userId, dto);
  }

  @Patch(':id/status')
  @RequirePermissions('users:manage')
  @ApiOperation({ summary: 'Activate, suspend, or archive a user account' })
  updateStatus(
    @Req() req: Request & { user: AuthenticatedUser },
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateUserStatusDto,
  ) {
    return this.usersService.updateStatus(req.user.userId, id, dto);
  }

  @Delete(':id/sessions/:sessionId')
  @ApiOperation({ summary: 'Revoke a specific user session' })
  revokeSession(
    @Req() req: Request & { user: AuthenticatedUser },
    @Param('id', ParseUUIDPipe) id: string,
    @Param('sessionId', ParseUUIDPipe) sessionId: string,
  ) {
    const isSelf = req.user.userId === id;
    const canManage = req.user.permissions.includes('users:manage');
    if (!isSelf && !canManage) {
      throw new ForbiddenException('Insufficient permissions to revoke session');
    }
    return this.usersService.revokeSession(req.user.userId, id, sessionId);
  }
}
