import { Module } from '@nestjs/common';
import { ProductsModule } from '../products/products.module';
import { EngineeringController } from './engineering.controller';
import { EngineeringService } from './engineering.service';

@Module({
  imports: [ProductsModule],
  controllers: [EngineeringController],
  providers: [EngineeringService],
})
export class EngineeringModule {}
