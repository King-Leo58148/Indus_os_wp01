import { Module } from '@nestjs/common';
import { ProjectsModule } from '../projects/projects.module';
import { ApprovalDecisionsService } from './approval-decisions.service';
import { ApprovalsController } from './approvals.controller';
import { ApprovalsService } from './approvals.service';
import { GateSkipsController } from './gate-skips.controller';
import { GateSkipsService } from './gate-skips.service';
import { GateRulesController } from './gate-rules.controller';
import { GateRulesService } from './gate-rules.service';
import { GatesService } from './gates.service';
import { ReviewActionsService } from './review-actions.service';
import { ReviewsController } from './reviews.controller';
import { ReviewsService } from './reviews.service';
import { TaskCommentsController } from './task-comments.controller';
import { TaskCommentsService } from './task-comments.service';
import { TasksController } from './tasks.controller';
import { TaskReviewerService } from './task-reviewer.service';
import { TaskTransitionsService } from './task-transitions.service';
import { TaskUpdatesService } from './task-updates.service';
import { TasksService } from './tasks.service';
import { TaskAssignmentsController } from './task-assignments.controller';
import { TaskAssignmentsService } from './task-assignments.service';
import { TaskHistoryController } from './task-history.controller';
import { TaskHistoryService } from './task-history.service';

@Module({
  imports: [ProjectsModule],
  controllers: [
    TasksController,
    ReviewsController,
    TaskCommentsController,
    ApprovalsController,
    GateRulesController,
    GateSkipsController,
    TaskAssignmentsController,
    TaskHistoryController,
  ],
  providers: [
    TasksService,
    TaskTransitionsService,
    TaskUpdatesService,
    TaskReviewerService,
    ReviewsService,
    TaskCommentsService,
    ReviewActionsService,
    ApprovalsService,
    ApprovalDecisionsService,
    GatesService,
    GateRulesService,
    GateSkipsService,
    TaskAssignmentsService,
    TaskHistoryService,
  ],
})
export class TasksModule {}
