import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import {
  Prisma,
  Project,
  ProjectMemberRole,
  ProjectStatus,
  TaskList,
  UserStatus,
} from '@prisma/client';
import { randomUUID } from 'crypto';
import { IAuditWriter, INotificationPublisher } from '../contracts/interfaces';
import { CONTRACTS_TOKENS } from '../contracts/tokens';
import { PrismaService } from '../prisma/prisma.service';
import { AuthenticatedUser } from '../rbac/auth-user.interface';
import {
  checkIdempotencyKey,
  lostRace,
  replayStored,
  requestHashOf,
  storeResponse,
} from '../tasks/idempotency';
import { conflict } from '../tasks/task-concurrency';
import {
  AddMemberDto,
  CreateListDto,
  CreateProjectDto,
  ListResponseDto,
  MemberListDto,
  MemberResponseDto,
  ProjectResponseDto,
} from './dto/projects.dto';
import { ProjectAccessService } from './project-access.service';

const toProject = (p: Project): ProjectResponseDto => ({
  id: p.id,
  orgId: p.orgId,
  name: p.name,
  key: p.key,
  description: p.description,
  status: p.status,
  createdBy: p.createdBy,
  createdAt: p.createdAt.toISOString(),
  updatedAt: p.updatedAt.toISOString(),
});

const toList = (l: TaskList): ListResponseDto => ({
  id: l.id,
  projectId: l.projectId,
  name: l.name,
  position: l.position,
  createdAt: l.createdAt.toISOString(),
});

/**
 * The minimum project endpoints the core flow needs (the lead, 18 Dec 2026):
 * create a project, add and list members, create a list. Not a projects module:
 * no update, archive, member removal or list editing yet.
 */
const LIST_ENDPOINT = 'POST /projects/{id}/lists';

@Injectable()
export class ProjectsService {
  private readonly logger = new Logger(ProjectsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly access: ProjectAccessService,
    @Inject(CONTRACTS_TOKENS.AUDIT_WRITER)
    private readonly auditWriter: IAuditWriter,
    @Inject(CONTRACTS_TOKENS.NOTIFICATION_PUBLISHER)
    private readonly notifications: INotificationPublisher,
  ) {}

  /** Needs project.create (admin, manager). The creator becomes the project's admin. */
  async create(
    user: AuthenticatedUser,
    dto: CreateProjectDto,
    { sourceIp }: { sourceIp?: string } = {},
  ): Promise<ProjectResponseDto> {
    if (!(await this.access.canInOrganisation(user, 'project.create'))) {
      throw new ForbiddenException('Missing project.create');
    }
    const orgId = await this.resolveOrgId();
    let project: Project;
    try {
      project = await this.prisma.$transaction(async (tx) => {
        const created = await tx.project.create({
          data: {
            orgId,
            name: dto.name,
            key: dto.key,
            description: dto.description ?? null,
            createdBy: user.userId,
            members: { create: { userId: user.userId, role: ProjectMemberRole.ADMIN } },
          },
        });
        await tx.activityEvent.create({
          data: {
            orgId,
            entityType: 'project',
            entityId: created.id,
            actorId: user.userId,
            eventType: 'project.created',
            afterJson: toProject(created) as unknown as Prisma.InputJsonObject,
          },
        });
        return created;
      });
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        throw conflict('project_key_taken', 'Another project already uses this key');
      }
      throw err;
    }
    const response = toProject(project);
    await this.audit(user, 'PROJECT_CREATED', 'projects', project.id, response, sourceIp);
    return response;
  }

  /** Needs project.member.read. */
  async listMembers(user: AuthenticatedUser, projectId: string): Promise<MemberListDto> {
    await this.project(projectId);
    await this.access.assertCan(user, projectId, 'project.member.read');
    const members = await this.prisma.projectMember.findMany({ where: { projectId } });
    const users = await this.prisma.user.findMany({
      where: { id: { in: members.map((m) => m.userId) } },
      select: { id: true, fullName: true },
    });
    const names = new Map(users.map((u) => [u.id, u.fullName]));
    return {
      data: members
        .map((m) => ({
          userId: m.userId,
          role: m.role,
          fullName: names.get(m.userId) ?? '',
        }))
        .sort(
          (a, b) =>
            a.fullName.localeCompare(b.fullName) || a.userId.localeCompare(b.userId),
        ),
    };
  }

  /** Needs project.member.add (admin, manager, project admin). The new member is told. */
  async addMember(
    user: AuthenticatedUser,
    projectId: string,
    dto: AddMemberDto,
    { sourceIp }: { sourceIp?: string } = {},
  ): Promise<MemberResponseDto> {
    const project = await this.writableProject(projectId);
    await this.access.assertCan(user, projectId, 'project.member.add');
    const member = await this.prisma.user.findFirst({
      where: { id: dto.userId, deletedAt: null },
      select: { id: true, fullName: true, status: true },
    });
    if (!member || member.status !== UserStatus.ACTIVE) {
      throw new BadRequestException('userId must be an active user');
    }
    const role = dto.role ?? ProjectMemberRole.MEMBER;
    try {
      await this.prisma.$transaction(async (tx) => {
        await tx.projectMember.create({ data: { projectId, userId: dto.userId, role } });
        await tx.activityEvent.create({
          data: {
            orgId: project.orgId,
            entityType: 'project',
            entityId: projectId,
            actorId: user.userId,
            eventType: 'project.member_added',
            afterJson: { userId: dto.userId, role },
          },
        });
      });
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        throw conflict('already_member', 'The user is already a member of this project');
      }
      throw err;
    }
    await this.audit(
      user,
      'PROJECT_MEMBER_ADDED',
      'projects',
      projectId,
      { userId: dto.userId, role },
      sourceIp,
    );
    if (dto.userId !== user.userId) {
      try {
        await this.notifications.publish({
          recipientUserId: dto.userId,
          category: 'PROJECT_UPDATE',
          title: 'You were added to a project',
          message: `You were added to "${project.name}" as ${role.toLowerCase()}.`,
          referenceEntity: 'projects',
          referenceId: projectId,
        });
      } catch (err) {
        this.logger.error(
          `Notification failed for a new member of project ${projectId}`,
          err instanceof Error ? err.stack : String(err),
        );
      }
    }
    return { userId: dto.userId, role, fullName: member.fullName };
  }

  /** Needs list.create (members and up). Without a position, after the last list. */
  async createList(
    user: AuthenticatedUser,
    projectId: string,
    dto: CreateListDto,
    { idempotencyKey, sourceIp }: { idempotencyKey?: string; sourceIp?: string } = {},
  ): Promise<ListResponseDto> {
    checkIdempotencyKey(idempotencyKey);
    const project = await this.writableProject(projectId);
    await this.access.assertCan(user, projectId, 'list.create');

    // Permission comes first, so a repeat is refused once access is lost. A
    // repeat with the same key and details returns the first list, with no
    // second list, event or audit entry.
    const requestHash = requestHashOf([projectId, dto.name, dto.position ?? null]);
    const replay = (key: string) =>
      replayStored<ListResponseDto>(
        this.prisma,
        user.userId,
        LIST_ENDPOINT,
        key,
        requestHash,
      );
    if (idempotencyKey) {
      const earlier = await replay(idempotencyKey);
      if (earlier) return earlier;
    }

    let response: ListResponseDto;
    try {
      response = await this.prisma.$transaction(async (tx) => {
        let position = dto.position;
        if (position === undefined) {
          const last = await tx.taskList.aggregate({
            where: { projectId, deletedAt: null },
            _max: { position: true },
          });
          position = last._max.position === null ? 0 : last._max.position + 1;
        }
        const created = await tx.taskList.create({
          data: { projectId, name: dto.name, position },
        });
        const result = toList(created);
        await tx.activityEvent.create({
          data: {
            orgId: project.orgId,
            entityType: 'project',
            entityId: projectId,
            actorId: user.userId,
            eventType: 'project.list_created',
            afterJson: result as unknown as Prisma.InputJsonObject,
          },
        });
        if (idempotencyKey) {
          await storeResponse(
            tx,
            user.userId,
            LIST_ENDPOINT,
            idempotencyKey,
            requestHash,
            result,
          );
        }
        return result;
      });
    } catch (err) {
      // The same request arrived twice at once and the other copy won.
      if (idempotencyKey && lostRace(err)) {
        const earlier = await replay(idempotencyKey);
        if (earlier) return earlier;
      }
      throw err;
    }
    await this.audit(user, 'LIST_CREATED', 'task_lists', response.id, response, sourceIp);
    return response;
  }

  private async project(id: string) {
    const project = await this.prisma.project.findFirst({
      where: { id, deletedAt: null },
    });
    if (!project) throw new NotFoundException('Project not found');
    return project;
  }

  private async writableProject(id: string) {
    const project = await this.project(id);
    if (project.status === ProjectStatus.ARCHIVED) {
      throw conflict('project_archived', 'An archived project cannot be changed');
    }
    return project;
  }

  // Users belong to no organisation yet, so this follows the single-organisation
  // convention of the documents and webhooks services: the oldest organisation.
  private async resolveOrgId(): Promise<string> {
    const organization = await this.prisma.organization.findFirst({
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: { id: true },
    });
    if (!organization) {
      throw new InternalServerErrorException(
        'No organization configured: run prisma/seed-tasks.ts first',
      );
    }
    return organization.id;
  }

  private async audit(
    user: AuthenticatedUser,
    actionType: string,
    affectedEntity: string,
    affectedRecordId: string,
    newValue: object,
    sourceIp?: string,
  ): Promise<void> {
    try {
      await this.auditWriter.write({
        actorId: user.userId,
        actionType,
        affectedEntity,
        affectedRecordId,
        previousValue: null,
        newValue: { ...newValue },
        sourceIp,
        sessionId: user.sessionId,
        result: 'SUCCESS',
        correlationId: randomUUID(),
      });
    } catch (err) {
      this.logger.error(
        `Audit write failed (${actionType} ${affectedRecordId})`,
        err instanceof Error ? err.stack : String(err),
      );
    }
  }
}
