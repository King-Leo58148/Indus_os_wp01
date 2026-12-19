import { Controller, Get, Query, Req } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiForbiddenResponse,
  ApiOkResponse,
  ApiTags,
} from '@nestjs/swagger';
import { Request } from 'express';
import { AuthenticatedUser } from '../rbac/auth-user.interface';
import { RequirePermissions } from '../rbac/decorators';
import {
  GithubIntegrationStatusDto,
  GithubBranchListDto,
  GithubBranchQueryDto,
  GithubPullRequestListDto,
  GithubPullRequestQueryDto,
  GithubRepositoryListDto,
  GithubRepositoryQueryDto,
} from './dto/github-integration.dto';
import { GithubIntegrationService } from './github-integration.service';

type RequestWithUser = Request & { user: AuthenticatedUser };

@ApiTags('GitHub Integration')
@ApiBearerAuth()
@Controller('integrations/github')
export class GithubIntegrationController {
  constructor(private readonly github: GithubIntegrationService) {}

  @Get('status')
  @RequirePermissions('product.read')
  @ApiOkResponse({ type: GithubIntegrationStatusDto })
  status(): Promise<GithubIntegrationStatusDto> {
    return this.github.status();
  }

  @Get('repositories')
  @RequirePermissions('product.read')
  @ApiOkResponse({ type: GithubRepositoryListDto })
  @ApiForbiddenResponse({ description: 'Insufficient permission or scope' })
  repositories(
    @Req() req: RequestWithUser,
    @Query() query: GithubRepositoryQueryDto,
  ): Promise<GithubRepositoryListDto> {
    return this.github.repositories(req.user, query);
  }

  @Get('pull-requests')
  @RequirePermissions('product.read')
  @ApiOkResponse({ type: GithubPullRequestListDto })
  @ApiForbiddenResponse({ description: 'Insufficient permission or scope' })
  pullRequests(
    @Req() req: RequestWithUser,
    @Query() query: GithubPullRequestQueryDto,
  ): Promise<GithubPullRequestListDto> {
    return this.github.pullRequests(req.user, query);
  }

  @Get('branches')
  @RequirePermissions('product.read')
  @ApiOkResponse({ type: GithubBranchListDto })
  @ApiForbiddenResponse({ description: 'Insufficient permission or scope' })
  branches(
    @Req() req: RequestWithUser,
    @Query() query: GithubBranchQueryDto,
  ): Promise<GithubBranchListDto> {
    return this.github.branches(req.user, query);
  }
}
