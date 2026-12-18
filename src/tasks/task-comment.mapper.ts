import { TaskComment } from '@prisma/client';
import { TaskCommentResponseDto } from './dto/task-comments.dto';

export const toTaskComment = (comment: TaskComment): TaskCommentResponseDto => ({
  id: comment.id,
  taskId: comment.taskId,
  parentId: comment.parentId,
  authorId: comment.authorId,
  body: comment.body,
  createdAt: comment.createdAt.toISOString(),
  editedAt: comment.editedAt?.toISOString() ?? null,
});
