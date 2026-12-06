import { Module } from '@nestjs/common';
import { EnvKeyProvider } from './env-key-provider';
import { KEY_PROVIDER } from './key-provider';
import { TokenCryptoService } from './token-crypto.service';

@Module({
  providers: [
    // Constructed eagerly at bootstrap so a malformed key stops the app from starting.
    { provide: KEY_PROVIDER, useFactory: () => new EnvKeyProvider(process.env) },
    TokenCryptoService,
  ],
  exports: [TokenCryptoService, KEY_PROVIDER],
})
export class CryptoModule {}
