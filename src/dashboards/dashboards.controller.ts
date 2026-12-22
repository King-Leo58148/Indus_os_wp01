import { Controller, Get, Req } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiForbiddenResponse,
  ApiOkResponse,
  ApiTags,
} from '@nestjs/swagger';
import { Request } from 'express';
import { AuthenticatedUser } from '../rbac/auth-user.interface';
import { DashboardExecutiveDto, DashboardHomeDto } from './dto/dashboards.dto';
import { DashboardsService } from './dashboards.service';

type RequestWithUser = Request & { user: AuthenticatedUser };

@ApiTags('Dashboards')
@ApiBearerAuth()
@Controller('dashboard')
export class DashboardsController {
  constructor(private readonly dashboards: DashboardsService) {}

  @Get('home')
  @ApiOkResponse({ type: DashboardHomeDto })
  home(@Req() req: RequestWithUser): Promise<DashboardHomeDto> {
    return this.dashboards.home(req.user);
  }

  @Get('executive')
  @ApiOkResponse({ type: DashboardExecutiveDto })
  @ApiForbiddenResponse({ description: 'Executive role required' })
  executive(@Req() req: RequestWithUser): Promise<DashboardExecutiveDto> {
    return this.dashboards.executive(req.user);
  }
}
