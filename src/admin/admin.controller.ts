import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Put, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Request } from 'express';
import { AuthenticatedUser } from '../rbac/auth-user.interface';
import { RequirePermissions } from '../rbac/decorators';
import { AdminService } from './admin.service';
import { CreateRoleDto, UpdateRolePermissionsDto, UpdateSystemSettingsDto } from './dto/admin.dto';

@ApiTags('Admin')
@ApiBearerAuth()
@Controller('admin')
export class AdminController {
  constructor(private readonly adminService: AdminService) {}

  @Get('roles')
  @RequirePermissions('roles:manage')
  @ApiOperation({ summary: 'List roles with their assigned permissions' })
  listRoles() {
    return this.adminService.listRoles();
  }

  @Post('roles')
  @RequirePermissions('roles:manage')
  @ApiOperation({ summary: 'Create a new role' })
  createRole(
    @Req() req: Request & { user: AuthenticatedUser },
    @Body() dto: CreateRoleDto,
  ) {
    return this.adminService.createRole(req.user.userId, dto);
  }

  @Put('roles/:id/permissions')
  @RequirePermissions('roles:manage')
  @ApiOperation({ summary: "Replace a role's permission set" })
  updateRolePermissions(
    @Req() req: Request & { user: AuthenticatedUser },
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateRolePermissionsDto,
  ) {
    return this.adminService.updateRolePermissions(req.user.userId, id, dto);
  }

  @Get('health')
  @RequirePermissions('admin:health')
  @ApiOperation({ summary: 'DB, storage, and background job health' })
  getHealth() {
    return this.adminService.getHealth();
  }

  @Get('integrations')
  @RequirePermissions('admin:health')
  @ApiOperation({ summary: 'Generic integration connection status (never exposes credentials)' })
  listIntegrations() {
    return this.adminService.listIntegrations();
  }

  @Get('settings')
  @RequirePermissions('admin:settings')
  @ApiOperation({ summary: 'Get system settings' })
  getSettings() {
    return this.adminService.getSettings();
  }

  @Patch('settings')
  @RequirePermissions('admin:settings')
  @ApiOperation({ summary: 'Update one or more system settings' })
  updateSettings(
    @Req() req: Request & { user: AuthenticatedUser },
    @Body() dto: UpdateSystemSettingsDto,
  ) {
    return this.adminService.updateSettings(req.user.userId, dto);
  }
}
