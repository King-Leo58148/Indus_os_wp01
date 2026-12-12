# Phase 2c: Storage Service Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Implement the `IStorageService` outbound contract — S3-compatible file upload/download with a MIME-type allowlist and a file-size limit — backed by a provider-switchable adapter (local filesystem for dev, S3 for staging/prod), so Phase 2d's Documents module (and, later, Dev 2/3 attachment flows) has a real place to put files.

**Architecture:** `IStorageService` (new, added to `src/contracts/interfaces.ts` — it doesn't exist yet, only `CONTRACTS_TOKENS.STORAGE_SERVICE` does) is implemented by two adapters sharing one validation helper: `LocalFileStorageService` (writes to a gitignored local directory) and `S3StorageService` (`@aws-sdk/client-s3`). `StorageModule` selects one via `STORAGE_PROVIDER` env var at provider-factory time, mirroring the existing `EMAIL_PROVIDER` / `ConsoleEmailSenderService` convention (`src/contracts/contracts.module.ts`). Both adapters return a stream for download rather than a signed URL, so callers (Phase 2d's `GET /documents/:id/download`) behave identically regardless of provider, and both run upload bytes through the same `assertUploadAllowed()` check before writing — so every caller of `IStorageService.upload()`, not just Documents, gets the allowlist/size-limit enforcement for free.

**Tech Stack:** NestJS, `@aws-sdk/client-s3` (new dependency), Node's `fs/promises` + `node:stream`, Jest (mock `fs` and the S3 client's `send()`, following `src/audit/audit.service.spec.ts`'s mocking style).

**Spec:** `DEVELOPER_1_IMPLEMENTATION_PLAN.md` (Phase 2 — Storage Service bullet, phase gate: "invalid file types/sizes are rejected"), `AI_CONTEXT.md` §2 (`IStorageService` is a Dev 1 outbound service) and §5, `handoffs/PHASE_2_HANDOFF.md` §3 gap 5 ("Phase 2c needs `IStorageService` added to `src/contracts/interfaces.ts` first").

## Global Constraints

- Add `IStorageService` to `src/contracts/interfaces.ts` without touching the already-frozen `IAuditWriter`, `INotificationPublisher`, `IEventBus`, `DomainEvent`, `DomainEventName` in that file.
- `STORAGE_SERVICE` DI token already exists in `src/contracts/tokens.ts` — bind it, don't rename it.
- New env vars (add to `.env.example`, all with working local-dev defaults so `npm run start:dev` needs no S3 account): `STORAGE_PROVIDER` (`local`|`s3`, default `local`), `STORAGE_LOCAL_DIR` (default `./storage-local`), `STORAGE_MAX_FILE_SIZE_MB` (default `25`), `STORAGE_ALLOWED_MIME_TYPES` (default `application/pdf,image/png,image/jpeg,text/plain,application/vnd.openxmlformats-officedocument.wordprocessingml.document`), `S3_BUCKET`, `S3_REGION`, `S3_ENDPOINT` (optional — for MinIO/non-AWS S3-compatible targets), `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` (the last four required only when `STORAGE_PROVIDER=s3`; leave blank in `.env.example`).
- Add `storage-local/` to `.gitignore` — uploaded file bytes never get committed.
- No new DB table in this plan — `IStorageService` is a stateless file I/O boundary; Phase 2d's `document_versions` table is what persists the `key` this service returns.
- "Attachment linking" (spec: associating files with tasks/projects/announcements) is realized per-consumer (e.g. Phase 2d's `document_versions.storage_key` column), not via a generic polymorphic attachments table — no second consumer of `IStorageService` exists in this repo yet (Dev 2/3 modules aren't built), so a shared linking table would be speculative.
- `IStorageService` itself performs no caller-identity authorization (it has no concept of "who may see this document") — "authorization checks before issuing/serving files" (spec) is enforced by the calling module (Phase 2d's controller checks `documents:view` before calling `getDownloadStream()`), matching how `IAuditWriter`/`INotificationPublisher` are identity-agnostic primitives today.

## Review Focus

- A file whose declared size is within the limit but whose actual buffer is larger (a caller lying about size) must still be rejected — the check must run against `buffer.length`, not a caller-supplied `sizeBytes` field.
- An upload with a MIME type not on the allowlist must be rejected with a 400-shaped error (`BadRequestException`), not silently stored or thrown as a 500.
- `getDownloadStream()` for a `key` that was never uploaded (or was deleted) must reject in a way the caller can turn into a 404, not throw an unhandled/opaque error.
- `LocalFileStorageService` must not let a `key` (or an `originalFilename` folded into a key) escape `STORAGE_LOCAL_DIR` via `../` path segments — sanitize before building the filesystem path.
- `S3StorageService`'s constructor/provider-factory must not throw (and crash app boot) when `STORAGE_PROVIDER=local` and the `S3_*` env vars are unset — the S3 client must only be constructed when `STORAGE_PROVIDER=s3`.

---

### Task 1: `IStorageService` contract + env scaffolding

**Files:**
- Modify: `src/contracts/interfaces.ts`
- Modify: `.env.example`
- Modify: `.gitignore`

**Interfaces:**
- Produces:
  ```typescript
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
  export interface IStorageService {
    upload(input: UploadFileInput): Promise<StoredFileMetadata>;
    getDownloadStream(key: string): Promise<DownloadedFile>;
    delete(key: string): Promise<void>;
  }
  ```

- [ ] **Step 1: Add the interfaces above to `src/contracts/interfaces.ts`** (append after `IEventBus`; do not reorder or edit the existing frozen interfaces).

- [ ] **Step 2: Add the env vars from Global Constraints to `.env.example`** under a new `# Storage (S3-compatible)` section, with the defaults listed there (blank for the four `S3_*` secrets).

- [ ] **Step 3: Add `storage-local/` to `.gitignore`.**

- [ ] **Step 4: Commit**

```bash
git add src/contracts/interfaces.ts .env.example .gitignore
git commit -m "feat(wp01): add IStorageService contract and storage env scaffolding"
```

---

### Task 2: Upload validation helper

**Files:**
- Create: `src/storage/storage-validation.ts`
- Test: `src/storage/storage-validation.spec.ts`

**Interfaces:**
- Consumes: none (pure functions over primitives — no Nest DI, so both adapters and their tests can call it directly).
- Produces:
  - `parseAllowedMimeTypes(csv: string): string[]` — splits on `,`, trims each entry.
  - `assertUploadAllowed(input: { mimeType: string; sizeBytes: number }, config: { allowedMimeTypes: string[]; maxSizeBytes: number }): void` — throws `BadRequestException` (from `@nestjs/common`) with a message naming which check failed; returns normally when both checks pass.

- [ ] **Step 1: Write the failing tests**

```typescript
// src/storage/storage-validation.spec.ts
describe('parseAllowedMimeTypes', () => {
  it('splits a comma-separated list and trims whitespace', () => {
    expect(parseAllowedMimeTypes('application/pdf, image/png')).toEqual(['application/pdf', 'image/png']);
  });
});

describe('assertUploadAllowed', () => {
  const config = { allowedMimeTypes: ['application/pdf'], maxSizeBytes: 1000 };
  it('does not throw when mimeType is allowed and sizeBytes is within the limit', () => {
    expect(() => assertUploadAllowed({ mimeType: 'application/pdf', sizeBytes: 500 }, config)).not.toThrow();
  });
  it('throws BadRequestException when mimeType is not in allowedMimeTypes', () => {
    expect(() => assertUploadAllowed({ mimeType: 'application/zip', sizeBytes: 500 }, config)).toThrow(BadRequestException);
  });
  it('throws BadRequestException when sizeBytes exceeds maxSizeBytes', () => {
    expect(() => assertUploadAllowed({ mimeType: 'application/pdf', sizeBytes: 1001 }, config)).toThrow(BadRequestException);
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npm test -- storage-validation.spec.ts`
Expected: FAIL with "Cannot find module './storage-validation'".

- [ ] **Step 3: Implement `parseAllowedMimeTypes` and `assertUploadAllowed` in `src/storage/storage-validation.ts`.**

- [ ] **Step 4: Run tests to verify they pass**

Run: `npm test -- storage-validation.spec.ts`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/storage/storage-validation.ts src/storage/storage-validation.spec.ts
git commit -m "feat(wp01): add storage upload validation helper"
```

---

### Task 3: `LocalFileStorageService`

**Files:**
- Create: `src/storage/local-file-storage.service.ts`
- Test: `src/storage/local-file-storage.service.spec.ts`

**Interfaces:**
- Consumes: `IStorageService`, `UploadFileInput`, `StoredFileMetadata`, `DownloadedFile` (Task 1); `assertUploadAllowed`, `parseAllowedMimeTypes` (Task 2); `ConfigService` (`@nestjs/config`) for `STORAGE_LOCAL_DIR`, `STORAGE_MAX_FILE_SIZE_MB`, `STORAGE_ALLOWED_MIME_TYPES`.
- Produces: `LocalFileStorageService implements IStorageService`, constructed with `(private readonly config: ConfigService)`.

- [ ] **Step 1: Write the failing tests**

```typescript
// src/storage/local-file-storage.service.spec.ts
// Use a real temp directory via `fs.mkdtempSync(path.join(os.tmpdir(), 'indus-storage-'))` as
// STORAGE_LOCAL_DIR for each test (afterEach: fs.rmSync(dir, { recursive: true, force: true })) —
// exercising real fs calls is simpler and more trustworthy here than mocking `fs/promises`.
describe('LocalFileStorageService.upload', () => {
  it('writes the buffer under the configured directory and returns key/originalFilename/mimeType/sizeBytes', async () => { /* upload a small pdf buffer; assert fs.existsSync(path.join(dir, result.key)); assert returned metadata matches input */ });
  it('rejects a disallowed mime type without writing a file', async () => { /* expect rejects BadRequestException; assert directory is still empty */ });
  it('sanitizes the filename so a key cannot escape the storage directory', async () => { /* originalFilename: '../../evil.txt'; assert the written file stays under dir (resolve(dir, result.key) still starts with dir) */ });
});

describe('LocalFileStorageService.getDownloadStream', () => {
  it('streams back bytes previously written by upload()', async () => { /* upload, then getDownloadStream(key); read the stream fully; assert it equals the original buffer */ });
  it('rejects for a key that was never uploaded', async () => { /* expect getDownloadStream('nonexistent-key') to reject */ });
});

describe('LocalFileStorageService.delete', () => {
  it('removes a previously uploaded file', async () => { /* upload, delete(key), assert fs.existsSync(path) === false */ });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npm test -- local-file-storage.service.spec.ts`
Expected: FAIL with "Cannot find module './local-file-storage.service'".

- [ ] **Step 3: Implement `LocalFileStorageService`**

`upload()`: read config (`STORAGE_ALLOWED_MIME_TYPES` → `parseAllowedMimeTypes`, `STORAGE_MAX_FILE_SIZE_MB` → `* 1024 * 1024`), call `assertUploadAllowed({ mimeType: input.mimeType, sizeBytes: input.buffer.length }, config)` — note `.length`, not a trusted field (Review Focus item 1) — then build `key = `${randomUUID()}-${sanitize(input.originalFilename)}`` where `sanitize` strips any `/`, `\`, and `..` segments (Review Focus item 4), `fs.mkdirSync(storageDir, { recursive: true })`, `fs.writeFileSync(path.join(storageDir, key), input.buffer)`, return `{ key, originalFilename: input.originalFilename, mimeType: input.mimeType, sizeBytes: input.buffer.length }`.
`getDownloadStream()`: resolve `path.join(storageDir, key)`, `fs.statSync` for `sizeBytes` (let an `ENOENT` propagate — Review Focus item 3, it's already an `Error`, the caller's 404 mapping is Phase 2d's job), `fs.createReadStream(fullPath)` for `stream`; `mimeType` isn't recoverable from the filesystem alone, so store it isn't needed here — Phase 2d's `document_versions` row is the source of truth for `mimeType` on download, so return a best-effort `'application/octet-stream'` when this method is called directly without that context. *(One line on this gap: a from-disk-only adapter cannot recover the original MIME type once written; callers that need the exact type back must keep it themselves, as Phase 2d's `document_versions.mimeType` column does.)*
`delete()`: `fs.unlinkSync(path.join(storageDir, key))`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `npm test -- local-file-storage.service.spec.ts`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/storage/local-file-storage.service.ts src/storage/local-file-storage.service.spec.ts
git commit -m "feat(wp01): add LocalFileStorageService for local dev"
```

---

### Task 4: `S3StorageService`

**Files:**
- Modify: `package.json` (add `@aws-sdk/client-s3`)
- Create: `src/storage/s3-storage.service.ts`
- Test: `src/storage/s3-storage.service.spec.ts`

**Interfaces:**
- Consumes: same as Task 3, plus `S3_BUCKET`, `S3_REGION`, `S3_ENDPOINT`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` from `ConfigService`.
- Produces: `S3StorageService implements IStorageService`, constructed with `(private readonly config: ConfigService)`, building its own `S3Client` lazily (Review Focus item 5 — only when actually used, never in a constructor that runs regardless of `STORAGE_PROVIDER`).

- [ ] **Step 1: Run `npm install @aws-sdk/client-s3`.**

- [ ] **Step 2: Write the failing tests**

```typescript
// src/storage/s3-storage.service.spec.ts
// Mock the S3Client's send() method directly (new S3StorageService(mockConfigService) with the
// client's `send` jest.fn() swapped in via a test-only accessor, or by mocking '@aws-sdk/client-s3'
// module-level per jest.mock pattern) — do not hit a real bucket.
describe('S3StorageService.upload', () => {
  it('sends a PutObjectCommand with the validated buffer and returns key/originalFilename/mimeType/sizeBytes', async () => { /* mock send() resolves {}; assert send called with a PutObjectCommand whose input.Bucket/Key/Body/ContentType match */ });
  it('rejects a disallowed mime type without calling send()', async () => { /* expect rejects BadRequestException; assert send not called */ });
});

describe('S3StorageService.getDownloadStream', () => {
  it('sends a GetObjectCommand and returns its Body as the stream plus ContentType/ContentLength', async () => { /* mock send() resolves { Body: <a Readable>, ContentType: 'application/pdf', ContentLength: 42 }; assert returned stream/mimeType/sizeBytes match */ });
});

describe('S3StorageService.delete', () => {
  it('sends a DeleteObjectCommand for the given key', async () => { /* assert send called with DeleteObjectCommand whose input.Key === key */ });
});
```

- [ ] **Step 3: Run tests to verify they fail**

Run: `npm test -- s3-storage.service.spec.ts`
Expected: FAIL with "Cannot find module './s3-storage.service'".

- [ ] **Step 4: Implement `S3StorageService`**

Build the key the same way as `LocalFileStorageService` (`${randomUUID()}-${sanitize(originalFilename)}`) and validate with `assertUploadAllowed` before sending. `upload()`: `this.client.send(new PutObjectCommand({ Bucket: config.bucket, Key: key, Body: input.buffer, ContentType: input.mimeType }))`. `getDownloadStream()`: `const res = await this.client.send(new GetObjectCommand({ Bucket: config.bucket, Key: key })); return { stream: res.Body as NodeJS.ReadableStream, mimeType: res.ContentType ?? 'application/octet-stream', sizeBytes: res.ContentLength ?? 0 };`. `delete()`: `this.client.send(new DeleteObjectCommand({ Bucket: config.bucket, Key: key }))`. Construct `new S3Client({ region: config.region, endpoint: config.endpoint || undefined, credentials: { accessKeyId: config.accessKeyId, secretAccessKey: config.secretAccessKey } })` once, lazily, the first time any method runs (e.g. a private `getClient()` that memoizes) — not in the constructor, so this class can be instantiated (but never called) when `STORAGE_PROVIDER=local` without needing valid S3 env vars.

- [ ] **Step 5: Run tests to verify they pass**

Run: `npm test -- s3-storage.service.spec.ts`
Expected: PASS

- [ ] **Step 6: Commit**

```bash
git add package.json package-lock.json src/storage/s3-storage.service.ts src/storage/s3-storage.service.spec.ts
git commit -m "feat(wp01): add S3StorageService for staging/prod"
```

---

### Task 5: `StorageModule` — provider selection

**Files:**
- Create: `src/storage/storage.module.ts`
- Modify: `src/app.module.ts`

**Interfaces:**
- Consumes: `LocalFileStorageService` (Task 3), `S3StorageService` (Task 4), `CONTRACTS_TOKENS.STORAGE_SERVICE` (`src/contracts/tokens.ts`).
- Produces: `StorageModule` exporting `CONTRACTS_TOKENS.STORAGE_SERVICE`; Phase 2d's `DocumentsModule` will `@Inject(CONTRACTS_TOKENS.STORAGE_SERVICE)` to get whichever adapter is active.

- [ ] **Step 1: Implement `StorageModule`**

```typescript
@Global()
@Module({
  providers: [
    LocalFileStorageService,
    S3StorageService,
    {
      provide: CONTRACTS_TOKENS.STORAGE_SERVICE,
      useFactory: (config: ConfigService, local: LocalFileStorageService, s3: S3StorageService) =>
        config.get<string>('STORAGE_PROVIDER', 'local') === 's3' ? s3 : local,
      inject: [ConfigService, LocalFileStorageService, S3StorageService],
    },
  ],
  exports: [CONTRACTS_TOKENS.STORAGE_SERVICE],
})
export class StorageModule {}
```

- [ ] **Step 2: Register `StorageModule` in `src/app.module.ts`'s `imports` array** (alongside `NotificationsModule`).

- [ ] **Step 3: Run the full test suite**

Run: `npm test`
Expected: PASS (all existing + new tests; app boots without an `S3Client` being constructed since `STORAGE_PROVIDER` defaults to `local`).

- [ ] **Step 4: Commit**

```bash
git add src/storage/storage.module.ts src/app.module.ts
git commit -m "feat(wp01): wire StorageModule with local/S3 provider selection"
```
