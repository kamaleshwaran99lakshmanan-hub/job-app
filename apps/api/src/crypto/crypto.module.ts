import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env';
import { AzureKeyVaultKeyProvider } from './azure-key-vault-key-provider';
import { EnvKeyProvider } from './env-key-provider';
import { KEY_PROVIDER } from './key-provider';
import { TokenCryptoService } from './token-crypto.service';

@Module({
  providers: [
    // Constructed eagerly at bootstrap so a malformed key (or an unreachable vault) stops the app from starting.
    // KEY_VAULT_URI selects Azure Key Vault; otherwise keys come from env vars exactly as before.
    {
      provide: KEY_PROVIDER,
      inject: [ConfigService],
      useFactory: async (config: ConfigService<Env, true>) => {
        const vault = config.get('KEY_VAULT_URI', { infer: true });
        if (!vault) return new EnvKeyProvider(process.env);
        const provider = AzureKeyVaultKeyProvider.create(vault, config.get('KEY_VAULT_KEY_PREFIX', { infer: true }));
        await provider.init();
        return provider;
      },
    },
    TokenCryptoService,
  ],
  exports: [TokenCryptoService, KEY_PROVIDER],
})
export class CryptoModule {}
