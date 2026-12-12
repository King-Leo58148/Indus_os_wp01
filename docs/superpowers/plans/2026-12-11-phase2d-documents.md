# Phase 2d: Documents Module Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Implement the Documents module — `documents`/`document_versions`/`document_approvals` tables, CRUD + versioned file upload/download backed by Phase 2c's `IStorageService`, and an approval workflow that emits `document.approved` on `IEventBus` and writes an `IAuditWriter` record, completing the Phase 2 phase gate ("unauthorized file downloads fail; invalid file types/sizes are rejected").

**Architecture:** One `DocumentsModule` owning three tables. `DocumentsService` holds all three (single-table-owner convention extended to "single-service-owns-its-related-tables", matching how `NotificationsService` alone touches `notifications`). File bytes never touch Prisma — `DocumentsService` calls `CONTRACTS_TOKENS.STORAGE_SERVICE` (Phase 2c) to write/read bytes and stores only the returned `key` + metadata in `document_versions`. Ownership (not just the global `documents:*` permission) gates mutation: a caller needs `documents:create` *and* to be the document's `ownerUserId` to add a version or edit metadata — this is a deliberate, narrower rule than Notifications' "scoped to caller" because documents are visible org-wide (no per-document ACL in this plan — see Global Constraints).

**Tech Stack:** NestJS, `@nestjs/platform-express` (`FileInterceptor`, already a dependency), `@types/multer` (new dev dependency), Prisma/PostgreSQL, Jest.

**Spec:** `DEVELOPER_1_IMPLEMENTATION_PLAN.md` (Phase 2 — Documents Module bullet and phase gate), `AI_CONTEXT.md` §3 (Documents table ownership) and §4 (`document.approved` event), `handoffs/PHASE_2_HANDOFF.md`, `src/contracts/interfaces.ts` (frozen `IEventBus`/`DomainEvent`/`DomainEventName`, and `IStorageService` from `docs/superpowers/plans/2026-12-11-phase2c-storage.md` — **this plan depends on that one being implemented first**).

## Global Constraints

- Only `DocumentsModule` writes to `documents`, `document_versions`, `document_approvals` (per-table ownership convention already used for `notifications`/`audit_events`).
- Do not modify the frozen `IEventBus`/`DomainEvent`/`DomainEventName` — `document.approved` is the only event this plan emits; a rejection writes an audit record only, no event (there is no `document.rejected` member to emit and the interface isn't extended for this plan).
- All `/documents*` endpoints require authentication (no `@Public()`) and the permission already seeded in `prisma/seed.ts`: `documents:view` (list/get/download), `documents:create` (create/update/add version), `documents:approve` (decide).
- **Deliberate scope cut, matching this project's "decide, don't rediscover" convention from `PHASE_2_HANDOFF.md`:** this plan does **not** build a `document_permissions` per-document ACL table. Visibility is global to any caller holding `documents:view`; only *mutation* (update, add version) is further gated by ownership. A granular per-document ACL is deferred until a real second consumer (Dev 2/3) needs one — building it now would be speculative.
- A document in `DRAFT` is the only status that can receive a new approval decision — once `APPROVED` or `REJECTED`, it is terminal for this plan (no re-review, no un-approve). Enforce this with a conditional `updateMany` (`where: { id, status: 'DRAFT' }`) inside the same transaction as the `document_approvals` insert, the same "DB guarantee, not a prior read" pattern `AuditService`/`NotificationsService` already use — a `findFirst`-then-`update` here would have the identical TOCTOU race Phase 2a's audit writer was fixed for.
- Version numbers are not pre-computed and trusted — `document_versions` has `@@unique([documentId, versionNumber])`; a racing duplicate insert must surface as a clean `ConflictException`, not silently corrupt or overwrite a sibling version.
- All new DB columns/tables follow the existing naming convention (`@map`, UUID PKs, `createdAt @default(now())`).
- Cap the `FileInterceptor`'s own `limits.fileSize` at a fixed 50 MiB regardless of `STORAGE_MAX_FILE_SIZE_MB` — this is a blunt pre-validation memory-safety ceiling (reject absurdly large request bodies before they're even fully buffered), not the configurable business-logic limit; `IStorageService.upload()`'s `assertUploadAllowed` (Phase 2c) is still what enforces the real, configurable limit and the MIME allowlist.
- Self-approval (the document owner approving/rejecting their own document) is **not** blocked in this plan — out of scope; note it, don't silently decide it away or silently allow it without comment.
- The spec's Page 45 mention of **comments** on a document is **out of scope for this plan** — no `document_comments` table or endpoint. Comments aren't in the Phase 2 phase-gate criteria (unauthorized downloads fail; invalid file types/sizes rejected) and no other Phase 2 deliverable depends on them; treat as a P2/Phase 5-style backlog item, not a silent omission.

## Review Focus

- `PATCH /documents/:id` or `POST /documents/:id/versions` from a caller who holds `documents:create` globally but does not own the document must be rejected (403), never silently apply to someone else's document.
- `POST /documents/:id/approvals` on a document that is already `APPROVED`/`REJECTED` must fail (409), not re-emit a second `document.approved` event or silently overwrite the prior decision.
- `GET /documents/:id/download` for a document with zero uploaded versions must 404, not throw an unhandled storage error or stream zero/garbage bytes.
- Two concurrent `POST /documents/:id/versions` calls for the same document must not both succeed with the same `versionNumber` — the DB unique constraint must surface as a clean conflict, not a corrupted/ambiguous "current version."
- `GET /documents?pageSize=100000` must be clamped the same way `GET /notifications` already is (Phase 2b precedent) — no unbounded table scan.

---

### Task 1: Prisma models — `Document`, `DocumentVersion`, `DocumentApproval`

**Files:**
- Modify: `prisma/schema.prisma`

**Interfaces:**
- Produces: Prisma models `Document` → `documents`, `DocumentVersion` → `document_versions`, `DocumentApproval` → `document_approvals`; enums `DocumentStatus` (`DRAFT | APPROVED | REJECTED`), `ApprovalDecision` (`APPROVED | REJECTED`); `User.documents Document[]` relation.

- [ ] **Step 1: Add the enums and models**

```prisma
enum DocumentStatus {
  DRAFT
  APPROVED
  REJECTED
}

enum ApprovalDecision {
  APPROVED
  REJECTED
}

model Document {
  id          String         @id @default(uuid()) @db.Uuid
  title       String
  description String?
  ownerUserId String         @map("owner_user_id") @db.Uuid
  status      DocumentStatus @default(DRAFT)
  createdAt   DateTime       @default(now()) @map("created_at")
  updatedAt   DateTime       @updatedAt @map("updated_at")

  owner     User               @relation(fields: [ownerUserId], references: [id], onDelete: Cascade)
  versions  DocumentVersion[]
  approvals DocumentApproval[]

  @@index([ownerUserId])
  @@index([status])
  @@map("documents")
}

model DocumentVersion {
  id               String   @id @default(uuid()) @db.Uuid
  documentId       String   @map("document_id") @db.Uuid
  versionNumber    Int      @map("version_number")
  storageKey       String   @map("storage_key")
  originalFilename String   @map("original_filename")
  mimeType         String   @map("mime_type")
  sizeBytes        Int      @map("size_bytes")
  uploadedByUserId String   @map("uploaded_by_user_id") @db.Uuid
  createdAt        DateTime @default(now()) @map("created_at")

  document Document @relation(fields: [documentId], references: [id], onDelete: Cascade)

  @@unique([documentId, versionNumber])
  @@index([documentId])
  @@map("document_versions")
}

model DocumentApproval {
  id             String           @id @default(uuid()) @db.Uuid
  documentId     String           @map("document_id") @db.Uuid
  approverUserId String           @map("approver_user_id") @db.Uuid
  decision       ApprovalDecision
  comment        String?
  correlationId  String           @map("correlation_id")
  createdAt      DateTime         @default(now()) @map("created_at")

  document Document @relation(fields: [documentId], references: [id], onDelete: Cascade)

  @@index([documentId])
  @@map("document_approvals")
}
```

Add `documents Document[]` to `model User`'s relation block.

- [ ] **Step 2: Generate the migration SQL**

Run: `npx prisma migrate diff --from-url "$DATABASE_URL" --to-schema-datamodel prisma/schema.prisma --script > /tmp/documents.sql`
Hand-write the output into `prisma/migrations/<timestamp>_add_documents/migration.sql` (non-interactive environment — same workaround as Phase 2a/2b).

- [ ] **Step 3: Apply and regenerate the client**

Run: `npx prisma migrate deploy && npm run prisma:generate`
Expected: migration applies cleanly; `prisma.document`/`prisma.documentVersion`/`prisma.documentApproval` and `DocumentStatus`/`ApprovalDecision` are available.

- [ ] **Step 4: Commit**

```bash
git add prisma/schema.prisma prisma/migrations
git commit -m "feat(wp01): add documents, document_versions, document_approvals tables"
```

---

### Task 2: `DocumentsService` — create, list, get, update

**Files:**
- Create: `src/documents/documents.service.ts`
- Create: `src/documents/dto/documents.dto.ts`
- Test: `src/documents/documents.service.spec.ts`

**Interfaces:**
- Consumes: `PrismaService`.
- Produces:
  - `DocumentView = { id: string; title: string; description: string | null; ownerUserId: string; status: DocumentStatus; createdAt: Date; updatedAt: Date; latestVersion: DocumentVersionSummary | null }`
  - `DocumentVersionSummary = { versionNumber: number; originalFilename: string; mimeType: string; sizeBytes: number; createdAt: Date }`
  - `CreateDocumentDto { title: string; description?: string }`, `UpdateDocumentDto { title?: string; description?: string }`, `ListDocumentsQueryDto { page?: number = 1; pageSize?: number = 20 (max 100); status?: DocumentStatus }` — same `@Type`/`@Min`/`@Max`/`@IsOptional` shape as `ListNotificationsQueryDto` (`src/notifications/dto/notifications.dto.ts`).
  - `DocumentsService.create(ownerUserId: string, dto: CreateDocumentDto): Promise<DocumentView>`
  - `DocumentsService.findAll(query: ListDocumentsQueryDto): Promise<{ items: DocumentView[]; total: number; page: number; pageSize: number }>`
  - `DocumentsService.findById(id: string): Promise<DocumentView>` (throws `NotFoundException`)
  - `DocumentsService.update(userId: string, id: string, dto: UpdateDocumentDto): Promise<DocumentView>` (throws `NotFoundException`, then `ForbiddenException` if `userId !== ownerUserId`)
  - private `toView(document, versions): DocumentView` — shared by every method below and by Task 3/5.

- [ ] **Step 1: Write the DTOs** in `src/documents/dto/documents.dto.ts` (mirror `ListNotificationsQueryDto`'s decorators for `page`/`pageSize`; `status` is `@IsOptional() @IsEnum(DocumentStatus)`).

- [ ] **Step 2: Write the failing tests**

```typescript
// src/documents/documents.service.spec.ts
describe('DocumentsService.create', () => {
  it('creates a DRAFT document owned by the caller', async () => { /* mockPrisma.document.create resolves; assert called with data.ownerUserId === ownerUserId, data.status defaulted by Prisma (not passed explicitly); result.status === 'DRAFT' */ });
});

describe('DocumentsService.findAll', () => {
  it('paginates and includes each document\'s latest version', async () => { /* mockPrisma.document.findMany resolves docs with a `versions` array of length <=1 each; assert skip/take match page/pageSize; assert latestVersion mapped from versions[0] */ });
  it('filters by status when provided', async () => { /* assert where.status === dto.status */ });
});

describe('DocumentsService.findById', () => {
  it('throws NotFoundException when the document does not exist', async () => { /* mockPrisma.document.findUnique resolves null */ });
});

describe('DocumentsService.update', () => {
  it('updates title/description for the owner', async () => { /* mockPrisma.document.findUnique resolves { ownerUserId: userId, ... }; assert prisma.document.update called with where: { id }, data matching dto */ });
  it('throws ForbiddenException when the caller is not the owner', async () => { /* mockPrisma.document.findUnique resolves { ownerUserId: 'someone-else', ... }; expect rejects ForbiddenException; assert prisma.document.update NOT called */ });
});
```

- [ ] **Step 3: Run tests to verify they fail**

Run: `npm test -- documents.service.spec.ts`
Expected: FAIL with "DocumentsService is not defined".

- [ ] **Step 4: Implement `create`, `findAll`, `findById`, `update`, and `toView` in `DocumentsService`**

`toView(document, versions)`: `{ ...document fields, latestVersion: versions[0] ? { versionNumber: versions[0].versionNumber, originalFilename: versions[0].originalFilename, mimeType: versions[0].mimeType, sizeBytes: versions[0].sizeBytes, createdAt: versions[0].createdAt } : null }`.
`findAll()`: `where = { ...(query.status ? { status: query.status } : {}) }`; `prisma.document.findMany({ where, orderBy: { createdAt: 'desc' }, skip: (page-1)*pageSize, take: pageSize, include: { versions: { orderBy: { versionNumber: 'desc' }, take: 1 } } })` + `prisma.document.count({ where })` via `Promise.all`.
`findById()`: `prisma.document.findUnique({ where: { id }, include: { versions: { orderBy: { versionNumber: 'desc' }, take: 1 } } })`; throw `NotFoundException` if null.
`update()`: call `findById`-style lookup (reuse a private non-throwing-on-ownership helper, or just `findById` then check `.ownerUserId`); throw `ForbiddenException('Only the document owner may edit it')` if mismatched; else `prisma.document.update({ where: { id }, data: { title: dto.title, description: dto.description } })`.

- [ ] **Step 5: Run tests to verify they pass**

Run: `npm test -- documents.service.spec.ts`
Expected: PASS

- [ ] **Step 6: Commit**

```bash
git add src/documents/documents.service.ts src/documents/dto/documents.dto.ts src/documents/documents.service.spec.ts
git commit -m "feat(wp01): add DocumentsService create/list/get/update"
```

---

### Task 3: Versioned file upload + download

**Files:**
- Modify: `src/documents/documents.service.ts` (add `addVersion`, `getDownloadStream`)
- Test: `src/documents/documents.service.spec.ts` (add cases)

**Interfaces:**
- Consumes: `CONTRACTS_TOKENS.STORAGE_SERVICE` / `IStorageService` (Phase 2c, `src/contracts/interfaces.ts`).
- Produces:
  - `DocumentsService.addVersion(userId: string, documentId: string, file: { buffer: Buffer; originalFilename: string; mimeType: string }): Promise<DocumentVersionSummary>`
  - `DocumentsService.getDownloadStream(documentId: string): Promise<{ stream: NodeJS.ReadableStream; mimeType: string; sizeBytes: number; originalFilename: string }>`

- [ ] **Step 1: Write the failing tests**

```typescript
// added to src/documents/documents.service.spec.ts
describe('DocumentsService.addVersion', () => {
  it('uploads the file via IStorageService and creates version 1 for a document with none', async () => { /* mockPrisma.document.findUnique resolves { ownerUserId: userId }; mockPrisma.documentVersion.count resolves 0; mockStorage.upload resolves { key: 'k1', ... }; mockPrisma.documentVersion.create resolves { versionNumber: 1, ... }; assert storage.upload called with buffer/originalFilename/mimeType/uploaderId; assert documentVersion.create data.versionNumber === 1 and data.storageKey === 'k1' */ });
  it('increments versionNumber for a document that already has versions', async () => { /* mockPrisma.documentVersion.count resolves 2; assert create called with versionNumber: 3 */ });
  it('throws ForbiddenException when the caller does not own the document', async () => { /* mockPrisma.document.findUnique resolves { ownerUserId: 'someone-else' }; expect rejects ForbiddenException; assert storage.upload NOT called */ });
  it('throws ConflictException when a racing insert violates the (documentId, versionNumber) unique constraint', async () => { /* mockPrisma.documentVersion.create rejects a P2002 error (reuse uniqueConstraintError() pattern from audit.service.spec.ts); expect rejects ConflictException */ });
});

describe('DocumentsService.getDownloadStream', () => {
  it('returns a stream using the latest version\'s stored key, mimeType, and sizeBytes', async () => { /* mockPrisma.documentVersion.findFirst resolves { storageKey: 'k1', mimeType: 'application/pdf', sizeBytes: 10, originalFilename: 'a.pdf' }; mockStorage.getDownloadStream resolves { stream: aStream, mimeType: 'ignored', sizeBytes: 999 }; assert the SERVICE's returned mimeType/sizeBytes come from the document_versions row, not from the storage adapter's response */ });
  it('throws NotFoundException when the document has no uploaded version', async () => { /* mockPrisma.documentVersion.findFirst resolves null */ });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npm test -- documents.service.spec.ts`
Expected: FAIL with "addVersion is not a function".

- [ ] **Step 3: Implement `addVersion` and `getDownloadStream`**

Inject `@Inject(CONTRACTS_TOKENS.STORAGE_SERVICE) private readonly storage: IStorageService` in the constructor.

`addVersion()`: look up the document (`findUnique`), throw `NotFoundException` if missing, throw `ForbiddenException` if `document.ownerUserId !== userId`; `const nextVersionNumber = (await this.prisma.documentVersion.count({ where: { documentId } })) + 1;` (the count-then-create race is exactly what the `@@unique` constraint from Task 1 turns into a clean conflict, not corruption — Review Focus); `const stored = await this.storage.upload({ buffer: file.buffer, originalFilename: file.originalFilename, mimeType: file.mimeType, uploaderId: userId });` then `try { return await this.prisma.documentVersion.create({ data: { documentId, versionNumber: nextVersionNumber, storageKey: stored.key, originalFilename: file.originalFilename, mimeType: file.mimeType, sizeBytes: stored.sizeBytes, uploadedByUserId: userId } }); } catch (err) { if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') throw new ConflictException('Concurrent upload detected — retry'); throw err; }`.

`getDownloadStream()`: `const version = await this.prisma.documentVersion.findFirst({ where: { documentId }, orderBy: { versionNumber: 'desc' } }); if (!version) throw new NotFoundException('No uploaded file for this document');` then `const { stream } = await this.storage.getDownloadStream(version.storageKey); return { stream, mimeType: version.mimeType, sizeBytes: version.sizeBytes, originalFilename: version.originalFilename };` — note the returned `mimeType`/`sizeBytes` are the DB row's, not the adapter's (Review Focus / Phase 2c's "local adapter can't recover MIME type" gap note).

- [ ] **Step 4: Run tests to verify they pass**

Run: `npm test -- documents.service.spec.ts`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/documents/documents.service.ts src/documents/documents.service.spec.ts
git commit -m "feat(wp01): add versioned file upload and download to DocumentsService"
```

---

### Task 4: `DocumentsController` + `DocumentsModule` — REST endpoints

**Files:**
- Modify: `package.json` (add `@types/multer` dev dependency)
- Create: `src/documents/documents.controller.ts`
- Create: `src/documents/documents.module.ts`
- Modify: `src/app.module.ts`
- Test: `src/documents/documents.controller.spec.ts`

**Interfaces:**
- Consumes: `DocumentsService` (Tasks 2–3), `AuthenticatedUser`, `RequirePermissions` (`src/rbac/decorators.ts`).
- Produces: `GET/POST /api/v1/documents`, `GET/PATCH /api/v1/documents/:id`, `POST /api/v1/documents/:id/versions`, `GET /api/v1/documents/:id/download`; `DocumentsModule` (no `@Global()` — nothing outside this module needs to inject `DocumentsService` in this plan).

- [ ] **Step 1: Run `npm install --save-dev @types/multer`.**

- [ ] **Step 2: Write the failing controller tests**

```typescript
// src/documents/documents.controller.spec.ts
describe('DocumentsController', () => {
  it('create calls service.create with the authenticated user id and dto', async () => { /* ... */ });
  it('findAll calls service.findAll with the query', async () => { /* ... */ });
  it('findOne calls service.findById with the param id', async () => { /* ... */ });
  it('update calls service.update with the authenticated user id, param id, and dto', async () => { /* ... */ });
  it('addVersion throws BadRequestException when no file is attached', async () => { /* call addVersion(req, id, undefined); expect rejects/throws BadRequestException; assert service.addVersion NOT called */ });
  it('addVersion calls service.addVersion with the authenticated user id, param id, and the uploaded file\'s buffer/originalname/mimetype', async () => { /* ... */ });
  it('download sets Content-Type/Content-Disposition and pipes the stream to the response', async () => { /* mock service.getDownloadStream resolves { stream: { pipe: jest.fn() }, mimeType, sizeBytes, originalFilename }; mock res = { set: jest.fn(), } ; assert res.set called with Content-Type/Content-Disposition/Content-Length; assert stream.pipe called with res */ });
});
```

- [ ] **Step 3: Run tests to verify they fail**

Run: `npm test -- documents.controller.spec.ts`
Expected: FAIL with "DocumentsController is not defined".

- [ ] **Step 4: Implement `DocumentsController`**

```typescript
@ApiTags('Documents')
@ApiBearerAuth()
@Controller('documents')
export class DocumentsController {
  constructor(private readonly documentsService: DocumentsService) {}

  @Post()
  @RequirePermissions('documents:create')
  create(@Req() req: Request & { user: AuthenticatedUser }, @Body() dto: CreateDocumentDto) {
    return this.documentsService.create(req.user.userId, dto);
  }

  @Get()
  @RequirePermissions('documents:view')
  findAll(@Query() query: ListDocumentsQueryDto) {
    return this.documentsService.findAll(query);
  }

  @Get(':id')
  @RequirePermissions('documents:view')
  findOne(@Param('id', ParseUUIDPipe) id: string) {
    return this.documentsService.findById(id);
  }

  @Patch(':id')
  @RequirePermissions('documents:create')
  update(
    @Req() req: Request & { user: AuthenticatedUser },
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateDocumentDto,
  ) {
    return this.documentsService.update(req.user.userId, id, dto);
  }

  @Post(':id/versions')
  @RequirePermissions('documents:create')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 50 * 1024 * 1024 } }))
  addVersion(
    @Req() req: Request & { user: AuthenticatedUser },
    @Param('id', ParseUUIDPipe) id: string,
    @UploadedFile() file?: Express.Multer.File,
  ) {
    if (!file) throw new BadRequestException('file is required');
    return this.documentsService.addVersion(req.user.userId, id, {
      buffer: file.buffer,
      originalFilename: file.originalname,
      mimeType: file.mimetype,
    });
  }

  @Get(':id/download')
  @RequirePermissions('documents:view')
  async download(@Param('id', ParseUUIDPipe) id: string, @Res() res: Response) {
    const file = await this.documentsService.getDownloadStream(id);
    res.set({
      'Content-Type': file.mimeType,
      'Content-Disposition': `attachment; filename="${file.originalFilename}"`,
      'Content-Length': String(file.sizeBytes),
    });
    file.stream.pipe(res);
  }
}
```

(`POST /:id/approvals` is added in Task 5, on this same controller.)

- [ ] **Step 5: Implement `DocumentsModule`**

```typescript
@Module({
  controllers: [DocumentsController],
  providers: [DocumentsService],
})
export class DocumentsModule {}
```

- [ ] **Step 6: Register `DocumentsModule` in `src/app.module.ts`'s `imports`** (alongside `StorageModule`; Phase 2c must already be merged/present).

- [ ] **Step 7: Run tests to verify they pass**

Run: `npm test -- documents.controller.spec.ts`
Expected: PASS

- [ ] **Step 8: Commit**

```bash
git add package.json package-lock.json src/documents/documents.controller.ts src/documents/documents.module.ts src/documents/documents.controller.spec.ts src/app.module.ts
git commit -m "feat(wp01): wire DocumentsModule and documents REST endpoints"
```

---

### Task 5: Approvals — `document.approved` event + audit

**Files:**
- Modify: `src/documents/documents.service.ts` (add `decide`)
- Modify: `src/documents/documents.controller.ts` (add `POST :id/approvals`)
- Modify: `src/documents/dto/documents.dto.ts` (add `DecideApprovalDto`)
- Test: `src/documents/documents.service.spec.ts`, `src/documents/documents.controller.spec.ts` (add cases)

**Interfaces:**
- Consumes: `CONTRACTS_TOKENS.EVENT_BUS` / `IEventBus` and `CONTRACTS_TOKENS.AUDIT_WRITER` / `IAuditWriter` (`src/contracts/interfaces.ts`, `src/contracts/tokens.ts`).
- Produces: `DecideApprovalDto { decision: ApprovalDecision; comment?: string }`; `DocumentsService.decide(approverUserId: string, documentId: string, dto: DecideApprovalDto): Promise<{ id: string; decision: ApprovalDecision; comment: string | null; createdAt: Date }>`; `POST /api/v1/documents/:id/approvals`.

- [ ] **Step 1: Write `DecideApprovalDto`** in `src/documents/dto/documents.dto.ts` (`@IsEnum(ApprovalDecision) decision`; `@IsOptional() @IsString() comment?`).

- [ ] **Step 2: Write the failing tests**

```typescript
// added to src/documents/documents.service.spec.ts
describe('DocumentsService.decide', () => {
  it('on APPROVED: updates status, creates the approval row, emits document.approved, and writes an audit record', async () => {
    // mockPrisma.document.findUnique resolves { id: documentId, title: 't', status: 'DRAFT' }
    // mockPrisma.$transaction mocked to invoke its callback with a tx stub whose document.updateMany resolves { count: 1 }
    //   and documentApproval.create resolves { id: 'approval-1', decision: 'APPROVED', comment: null, createdAt: new Date() }
    // assert eventBus.emit called once with eventName: 'document.approved', recordId: documentId, actorId: approverUserId
    // assert auditWriter.write called with actionType: 'DOCUMENT_APPROVED', affectedEntity: 'documents', affectedRecordId: documentId, result: 'SUCCESS'
  });
  it('on REJECTED: updates status and writes an audit record but does not emit an event', async () => {
    // same transaction mocking with decision REJECTED
    // assert eventBus.emit NOT called; assert auditWriter.write called with actionType: 'DOCUMENT_REJECTED'
  });
  it('throws ConflictException when the document is not in DRAFT status', async () => {
    // tx.document.updateMany resolves { count: 0 }
    // expect decide(...) to reject ConflictException
    // assert eventBus.emit NOT called and auditWriter.write NOT called
  });
  it('throws NotFoundException when the document does not exist', async () => {
    // mockPrisma.document.findUnique resolves null
  });
});
```

- [ ] **Step 3: Run tests to verify they fail**

Run: `npm test -- documents.service.spec.ts`
Expected: FAIL with "decide is not a function".

- [ ] **Step 4: Implement `decide` in `DocumentsService`**

Inject `@Inject(CONTRACTS_TOKENS.EVENT_BUS) private readonly eventBus: IEventBus` and `@Inject(CONTRACTS_TOKENS.AUDIT_WRITER) private readonly auditWriter: IAuditWriter` in the constructor.

```typescript
async decide(approverUserId: string, documentId: string, dto: DecideApprovalDto) {
  const document = await this.prisma.document.findUnique({ where: { id: documentId } });
  if (!document) throw new NotFoundException('Document not found');

  const correlationId = randomUUID();
  const approval = await this.prisma.$transaction(async (tx) => {
    const updateResult = await tx.document.updateMany({
      where: { id: documentId, status: 'DRAFT' },
      data: { status: dto.decision },
    });
    if (updateResult.count === 0) {
      throw new ConflictException('Document has already been decided');
    }
    return tx.documentApproval.create({
      data: {
        documentId,
        approverUserId,
        decision: dto.decision,
        comment: dto.comment ?? null,
        correlationId,
      },
    });
  });

  if (dto.decision === 'APPROVED') {
    await this.eventBus.emit({
      eventName: 'document.approved',
      recordId: documentId,
      actorId: approverUserId,
      timestamp: new Date().toISOString(),
      correlationId,
      idempotencyKey: approval.id,
      payload: { documentId, title: document.title },
    });
  }

  await this.auditWriter.write({
    actorId: approverUserId,
    actionType: dto.decision === 'APPROVED' ? 'DOCUMENT_APPROVED' : 'DOCUMENT_REJECTED',
    affectedEntity: 'documents',
    affectedRecordId: documentId,
    newValue: { status: dto.decision, comment: dto.comment ?? null },
    result: 'SUCCESS',
    correlationId,
  });

  return approval;
}
```

Import `randomUUID` from `node:crypto`. The conditional `updateMany` inside the transaction — not a prior `findUnique` check — is what closes the race between two concurrent decisions (Global Constraints); throwing inside the `$transaction` callback rolls back the (would-be) `documentApproval.create` too.

- [ ] **Step 5: Run tests to verify they pass**

Run: `npm test -- documents.service.spec.ts`
Expected: PASS

- [ ] **Step 6: Add the controller endpoint and its tests**

```typescript
// added to src/documents/documents.controller.ts
@Post(':id/approvals')
@RequirePermissions('documents:approve')
decide(
  @Req() req: Request & { user: AuthenticatedUser },
  @Param('id', ParseUUIDPipe) id: string,
  @Body() dto: DecideApprovalDto,
) {
  return this.documentsService.decide(req.user.userId, id, dto);
}
```

```typescript
// added to src/documents/documents.controller.spec.ts
it('decide calls service.decide with the authenticated user id, param id, and dto', async () => { /* ... */ });
```

- [ ] **Step 7: Run the full test suite**

Run: `npm test`
Expected: PASS (all existing + new tests)

- [ ] **Step 8: Commit**

```bash
git add src/documents/
git commit -m "feat(wp01): add document approval workflow (document.approved event + audit)"
```

---

### Task 6: Postman + README sync

**Files:**
- Create: `postman/collections/Indus OS - WP-01 Phase 1 (Auth, Users & Health)/Documents/` (6 requests, `.resources/definition.yaml`)
- Modify: `postman/collections/Indus OS - WP-01 Phase 1 (Auth, Users & Health)/.resources/definition.yaml` (add `documentId` variable)
- Modify: `README.md`

Per this project's standing rule ("every time new code/endpoints are added, update \[the README\] in the same change" — `README.md` §7), add a `Documents` folder (order `5000`) mirroring the `Notifications` folder's structure from the merged Phase 2b PR: `Create Document`, `List Documents`, `Get Document`, `Update Document`, `Upload Document Version` (multipart `form-data`, key `file`, type `file`), `Download Document Version`, `Approve Document`. Capture `documentId` from `Create Document`'s response in an `afterResponse` script, the same pattern `List My Notifications` uses for `notificationId`.

- [ ] **Step 1: Write the request YAML files** (`$kind: "http-request"`, `Authorization: "Bearer {{accessToken}}"` header on each, matching `postman/collections/.../Notifications/*.request.yaml`'s style; `Upload Document Version` uses `body: { type: formdata, content: [{ key: file, type: file, src: './sample.pdf' }] }` — note in the request `description` that the `src` path is a placeholder the tester must point at a real local file).

- [ ] **Step 2: Lint the collection**

Run: `postman collection lint "postman/collections/Indus OS - WP-01 Phase 1 (Auth, Users & Health)"`
Expected: No issues found.

- [ ] **Step 3: Update `README.md`** — add the 7 new rows to §3's API table, the `Documents/` folder to §6.1's tree, `documentId` to §6.3's variable table, and a new run-order block in §6.4 (create → list → get → update → upload version → download → approve), following the exact pattern the merged Phase 2b docs commit used for Notifications.

- [ ] **Step 4: Commit**

```bash
git add README.md "postman/collections/Indus OS - WP-01 Phase 1 (Auth, Users & Health)"
git commit -m "docs(wp01): add Documents Postman requests and README coverage"
```
