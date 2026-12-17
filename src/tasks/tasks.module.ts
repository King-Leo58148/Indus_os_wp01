import { Module } from '@nestjs/common';
import { ProjectsModule } from '../projects/projects.module';
import { ReviewActionsService } from './review-actions.service';
import { ReviewsController } from './reviews.controller';
import { ReviewsService } from './reviews.service';
import { TasksController } from './tasks.controller';
import { TaskReviewerService } from './task-reviewer.service';
import { TaskTransitionsService } from './task-transitions.service';
import { TaskUpdatesService } from './task-updates.service';
import { TasksService } from './tasks.service';

@Module({
  imports: [ProjectsModule],
  controllers: [TasksController, ReviewsController],
  providers: [
    TasksService,
    TaskTransitionsService,
    TaskUpdatesService,
    TaskReviewerService,
    ReviewsService,
    ReviewActionsService,
  ],
})
export class TasksModule {}
