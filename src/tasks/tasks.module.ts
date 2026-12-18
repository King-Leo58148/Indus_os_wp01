import { Module } from '@nestjs/common';
import { ProjectsModule } from '../projects/projects.module';
import { ReviewsController } from './reviews.controller';
import { ReviewsService } from './reviews.service';
import { TaskCommentsController } from './task-comments.controller';
import { TaskCommentsService } from './task-comments.service';
import { TasksController } from './tasks.controller';
import { TaskReviewerService } from './task-reviewer.service';
import { TaskTransitionsService } from './task-transitions.service';
import { TaskUpdatesService } from './task-updates.service';
import { TasksService } from './tasks.service';

@Module({
  imports: [ProjectsModule],
  controllers: [TasksController, ReviewsController, TaskCommentsController],
  providers: [
    TasksService,
    TaskTransitionsService,
    TaskUpdatesService,
    TaskReviewerService,
    ReviewsService,
    TaskCommentsService,
  ],
})
export class TasksModule {}
