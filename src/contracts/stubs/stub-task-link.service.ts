import { Injectable } from '@nestjs/common';
import { ITaskLinkPort } from '../interfaces';

/**
 * Temporary Phase 0-3 stub for Dev 2's task service. Always reports the
 * task as existing, since there is no real tasks table to check against
 * yet — swapped for a real provider during Phase 4 integration.
 */
@Injectable()
export class StubTaskLinkService implements ITaskLinkPort {
  async taskExists(_taskId: string): Promise<boolean> {
    return true;
  }
}
