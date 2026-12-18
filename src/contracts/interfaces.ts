export interface AuditRecordInput {
  actorId?: string | null;
  actionType: string;
  affectedEntity: string;
  affectedRecordId: string;
  previousValue?: Record<string, unknown> | null;
  newValue?: Record<string, unknown> | null;
  sourceIp?: string | null;
  sessionId?: string | null;
  result: 'SUCCESS' | 'FAILURE' | 'DENIED';
  correlationId?: string;
}

export interface IAuditWriter {
  write(input: AuditRecordInput): Promise<void>;
}

export interface NotificationInput {
  recipientUserId: string;
  category:
    | 'TASK_ASSIGNED'
    | 'DEADLINE_REMINDER'
    | 'PROJECT_UPDATE'
    | 'REVIEW_REQUEST'
    | 'APPROVAL_REQUEST'
    | 'QA_RESULT'
    | 'ANNOUNCEMENT'
    | 'SYSTEM_ALERT';
  title: string;
  message: string;
  referenceEntity?: string;
  referenceId?: string;
}

export interface INotificationPublisher {
  publish(input: NotificationInput): Promise<void>;
}

export type DomainEventName =
  | 'task.assigned'
  | 'task.submitted'
  | 'task.reviewed'
  | 'task.qa_requested'
  | 'qa.completed'
  | 'task.completed'
  | 'task.reopened'
  | 'task.cancelled'
  | 'document.approved'
  | 'github.pull_request.updated'
  /** Added ahead of Dev 2's contracts PR, per his and Dev 1's agreed
   * event-flow — see EVENT_NOTIFICATION_MAP's recipientUserId for the
   * payload field each one is expected to carry. */
  | 'approval.requested'
  | 'approval.decided';

export interface DomainEvent<TPayload = Record<string, unknown>> {
  eventName: DomainEventName;
  recordId: string;
  actorId: string;
  timestamp: string;
  correlationId: string;
  idempotencyKey: string;
  /** Org/scope reference — required by Dev 2's cross-module event envelope. */
  orgId: string;
  /** Envelope shape version — bump when a breaking field change ships. */
  schemaVersion: string;
  payload: TPayload;
}

export interface IEventBus {
  emit<TPayload = Record<string, unknown>>(
    event: DomainEvent<TPayload>,
  ): Promise<void>;
}

export interface UploadFileInput {
  buffer: Buffer;
  originalFilename: string;
  mimeType: string;
  uploaderId: string;
}

export interface StoredFileMetadata {
  key: string;
  originalFilename: string;
  mimeType: string;
  sizeBytes: number;
}

export interface DownloadedFile {
  stream: NodeJS.ReadableStream;
  mimeType: string;
  sizeBytes: number;
}

export interface StorageHealth {
  ok: boolean;
  detail?: string;
}

export interface IStorageService {
  upload(input: UploadFileInput): Promise<StoredFileMetadata>;
  getDownloadStream(key: string): Promise<DownloadedFile>;
  delete(key: string): Promise<void>;
  healthCheck(): Promise<StorageHealth>;
}

export interface EmployeeProfileSummary {
  employeeId: string;
  userId: string;
  fullName: string;
  jobTitle: string;
  division: string;
  department: string;
  reportingManagerName: string | null;
  contactPhone?: string | null;
}

/**
 * Inbound port implemented by Dev 2's Employee/Organisation module.
 * Dev 1 uses a stub implementation during independent development.
 */
export interface IEmployeeDirectoryPort {
  getByUserId(userId: string): Promise<EmployeeProfileSummary | null>;
  isUserInDivision(userId: string, division: string): Promise<boolean>;
}

export interface EmailMessage {
  to: string;
  subject: string;
  textBody: string;
  htmlBody?: string;
}

export interface IEmailSender {
  send(message: EmailMessage): Promise<void>;
}

export interface SearchResultItem {
  sourceType: string;
  id: string;
  title: string;
  snippet: string | null;
  updatedAt: string;
}

/**
 * Inbound port for federated search over Dev 2/3 entities (tasks, projects,
 * products, etc). Dev 1 uses an empty stub implementation during independent
 * development; each result's permission check is the responsibility of the
 * real provider swapped in at Phase 4 integration.
 */
export interface ISearchableSourcePort {
  search(query: string, requesterUserId: string): Promise<SearchResultItem[]>;
}

/**
 * Inbound port implemented by Dev 2's task service, for linking a meeting
 * action item to one of their tasks. Dev 1 uses a stub implementation
 * during independent development: it cannot confirm the task is real, so
 * it never rejects a link — Phase 4 integration swaps in a provider that
 * actually validates taskId against Dev 2's tasks table.
 */
export interface ITaskLinkPort {
  taskExists(taskId: string): Promise<boolean>;
}
