import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Database } from './database';

// Sin DATABASE_URL el servicio funciona como en el laboratorio original, con la
// idempotencia en memoria. En ese caso el proveedor es null.
@Module({
  providers: [
    {
      provide: Database,
      useFactory: (config: ConfigService) => {
        const url = config.get<string>('DATABASE_URL');
        return url ? new Database(url) : null;
      },
      inject: [ConfigService],
    },
  ],
  exports: [Database],
})
export class DatabaseModule {}
