import { Module } from '@nestjs/common';
import { ProductsModule } from '../products/products.module';
import { QaController } from './qa.controller';
import { QaService } from './qa.service';

@Module({
  imports: [ProductsModule],
  controllers: [QaController],
  providers: [QaService],
})
export class QaModule {}
