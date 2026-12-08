import { Injectable } from '@nestjs/common';
import {
  EmployeeProfileSummary,
  IEmployeeDirectoryPort,
} from '../interfaces';

/**
 * Temporary Phase 0-3 stub for Dev 2's Employee/Organisation module.
 * Replace with Dev 2's real provider during Phase 4 integration.
 */
@Injectable()
export class StubEmployeeDirectoryService implements IEmployeeDirectoryPort {
  private readonly mockProfiles = new Map<string, EmployeeProfileSummary>();

  async getByUserId(userId: string): Promise<EmployeeProfileSummary | null> {
    const existing = this.mockProfiles.get(userId);
    if (existing) {
      return existing;
    }

    return {
      employeeId: `stub-emp-${userId.slice(0, 8)}`,
      userId,
      fullName: 'Indus Employee (Stub)',
      jobTitle: 'Backend Engineer',
      division: 'Engineering',
      department: 'Platform',
      reportingManagerName: 'Technical Lead (Stub)',
      contactPhone: null,
    };
  }

  async isUserInDivision(userId: string, division: string): Promise<boolean> {
    const profile = await this.getByUserId(userId);
    if (!profile) {
      return false;
    }
    return profile.division.toLowerCase() === division.toLowerCase();
  }
}
