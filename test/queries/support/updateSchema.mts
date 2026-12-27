// regenerates the types in ./zapatos from schema.sql: run with `npm run test:schema`

import { generate } from 'zapatos/generate';
import { globalSetup, globalTeardown } from './setup.mts';
import { urlForDatabase } from './server.mts';
import { zapatosConfig } from './zapatosConfig.mts';

await globalSetup();
try {
  await generate({
    ...zapatosConfig,
    db: { connectionString: urlForDatabase(process.env.ZAPATOS_TEST_TEMPLATE!) },
    outDir: import.meta.dirname,
  });
} finally {
  await globalTeardown();
}
