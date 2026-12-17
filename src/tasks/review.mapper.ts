import { Review } from '@prisma/client';
import { ReviewResponseDto } from './dto/reviews.dto';

export const toReview = (review: Review): ReviewResponseDto => ({
  id: review.id,
  taskId: review.taskId,
  reviewType: review.reviewType,
  reviewerId: review.reviewerId,
  status: review.status,
  summary: review.summary,
  createdBy: review.createdBy,
  createdAt: review.createdAt.toISOString(),
  completedAt: review.completedAt?.toISOString() ?? null,
  completedBy: review.completedBy,
});
