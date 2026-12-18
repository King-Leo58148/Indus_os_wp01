import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiHeader,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { Request } from 'express';
import { AuthenticatedUser } from '../rbac/auth-user.interface';
import {
  AddMemberDto,
  CreateListDto,
  CreateProjectDto,
  ListResponseDto,
  MemberListDto,
  MemberResponseDto,
  ProjectResponseDto,
} from './dto/projects.dto';
import { ProjectsService } from './projects.service';

type Req_ = Request & { user: AuthenticatedUser };

// No @RequirePermissions here: what a user may do depends on the project, so
// the service asks ProjectAccessService.
@ApiTags('Projects')
@ApiBearerAuth()
@Controller('projects')
export class ProjectsController {
  constructor(private readonly projects: ProjectsService) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Create a project (project.create)',
    description: 'Admins and managers. The creator becomes the project’s admin.',
  })
  @ApiCreatedResponse({ type: ProjectResponseDto })
  @ApiBadRequestResponse({ description: 'Invalid input' })
  @ApiForbiddenResponse({ description: 'Missing project.create' })
  @ApiConflictResponse({ description: 'project_key_taken' })
  create(@Req() req: Req_, @Body() dto: CreateProjectDto) {
    return this.projects.create(req.user, dto, { sourceIp: req.ip });
  }

  @Get(':id/members')
  @ApiOperation({ summary: 'List a project’s members (project.member.read)' })
  @ApiOkResponse({ type: MemberListDto })
  @ApiForbiddenResponse({ description: 'Not allowed in this project' })
  @ApiNotFoundResponse({ description: 'No such project' })
  listMembers(@Req() req: Req_, @Param('id', ParseUUIDPipe) id: string) {
    return this.projects.listMembers(req.user, id);
  }

  @Post(':id/members')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Add a member (project.member.add)',
    description:
      'Admins, managers and project admins. The user must be active; they are told.',
  })
  @ApiCreatedResponse({ type: MemberResponseDto })
  @ApiBadRequestResponse({ description: 'Invalid input, or not an active user' })
  @ApiForbiddenResponse({ description: 'Missing project.member.add in this project' })
  @ApiNotFoundResponse({ description: 'No such project' })
  @ApiConflictResponse({ description: 'already_member or project_archived' })
  addMember(
    @Req() req: Req_,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: AddMemberDto,
  ) {
    return this.projects.addMember(req.user, id, dto, { sourceIp: req.ip });
  }

  @Post(':id/lists')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Create a task list (list.create)' })
  @ApiHeader({
    name: 'Idempotency-Key',
    required: false,
    description: 'Repeat the same request with the same key to get the first list again.',
  })
  @ApiCreatedResponse({ type: ListResponseDto })
  @ApiBadRequestResponse({ description: 'Invalid input or Idempotency-Key' })
  @ApiForbiddenResponse({ description: 'Missing list.create in this project' })
  @ApiNotFoundResponse({ description: 'No such project' })
  @ApiConflictResponse({
    description: 'project_archived, or the Idempotency-Key was used with other details',
  })
  createList(
    @Req() req: Req_,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CreateListDto,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    return this.projects.createList(req.user, id, dto, {
      idempotencyKey,
      sourceIp: req.ip,
    });
  }
}
