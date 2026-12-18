import { Review, ReviewComment } from '@prisma/client';
import { ReviewCommentResponseDto, ReviewResponseDto } from './dto/reviews.dto';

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

export const toReviewComment = (comment: ReviewComment): ReviewCommentResponseDto => ({
  id: comment.id,
  reviewId: comment.reviewId,
  parentId: comment.parentId,
  authorId: comment.authorId,
  body: comment.body,
  createdAt: comment.createdAt.toISOString(),
});
