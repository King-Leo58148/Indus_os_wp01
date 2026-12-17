import { Module } from '@nestjs/common';
import { ProjectsModule } from '../projects/projects.module';
import { TasksController } from './tasks.controller';
import { TaskReviewerService } from './task-reviewer.service';
import { TaskTransitionsService } from './task-transitions.service';
import { TaskUpdatesService } from './task-updates.service';
import { TasksService } from './tasks.service';

@Module({
  imports: [ProjectsModule],
  controllers: [TasksController],
  providers: [
    TasksService,
    TaskTransitionsService,
    TaskUpdatesService,
    TaskReviewerService,
  ],
})
export class TasksModule {}
