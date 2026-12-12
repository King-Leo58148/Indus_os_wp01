import { Global, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { CONTRACTS_TOKENS } from '../contracts/tokens';
import { LocalFileStorageService } from './local-file-storage.service';
import { S3StorageService } from './s3-storage.service';

@Global()
@Module({
  providers: [
    LocalFileStorageService,
    S3StorageService,
    {
      provide: CONTRACTS_TOKENS.STORAGE_SERVICE,
      useFactory: (
        config: ConfigService,
        local: LocalFileStorageService,
        s3: S3StorageService,
      ) =>
        config.get<string>('STORAGE_PROVIDER', 'local') === 's3' ? s3 : local,
      inject: [ConfigService, LocalFileStorageService, S3StorageService],
    },
  ],
  exports: [CONTRACTS_TOKENS.STORAGE_SERVICE],
})
export class StorageModule {}
