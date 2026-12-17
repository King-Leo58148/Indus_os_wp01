import {
  ConflictException,
  Injectable,
  InternalServerErrorException,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { CreateDepartmentDto, UpdateDepartmentDto } from './dto/departments.dto';

@Injectable()
export class DepartmentsService {
  constructor(private readonly prisma: PrismaService) {}

  async create(dto: CreateDepartmentDto) {
    const orgId = await this.resolveOrgId();
    try {
      return await this.prisma.department.create({
        data: { orgId, name: dto.name },
      });
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        throw new ConflictException('A department with this name already exists');
      }
      throw err;
    }
  }

  async findAll() {
    return this.prisma.department.findMany({
      where: { deletedAt: null },
      orderBy: { name: 'asc' },
    });
  }

  async update(id: string, dto: UpdateDepartmentDto) {
    await this.findActiveOrThrow(id);
    try {
      return await this.prisma.department.update({
        where: { id },
        data: { name: dto.name },
      });
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        throw new ConflictException('A department with this name already exists');
      }
      throw err;
    }
  }

  async remove(id: string): Promise<void> {
    await this.findActiveOrThrow(id);
    await this.prisma.department.update({
      where: { id },
      data: { deletedAt: new Date() },
    });
  }

  private async findActiveOrThrow(id: string) {
    const department = await this.prisma.department.findFirst({
      where: { id, deletedAt: null },
    });
    if (!department) {
      throw new NotFoundException('Department not found');
    }
    return department;
  }

  // Single-org deployment today (see PRD non-goal: multi-org tenancy is not
  // required); `departments`/`webhooks` still carry org_id per the updated
  // DB schema so a later multi-org pass doesn't need a data migration.
  private async resolveOrgId(): Promise<string> {
    const organization = await this.prisma.organization.findFirst({ orderBy: { createdAt: 'asc' } });
    if (!organization) {
      throw new InternalServerErrorException(
        'No organization configured — run prisma/seed-tasks.ts before using this endpoint',
      );
    }
    return organization.id;
  }
}
