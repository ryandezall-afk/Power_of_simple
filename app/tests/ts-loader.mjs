import { registerHooks } from 'node:module';
import { existsSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';

const LOCAL_ECOSYSTEM_CORE_ENTRY = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../ecosystem-core/src/index.ts'
);

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === '@pos/ecosystem-core' && existsSync(LOCAL_ECOSYSTEM_CORE_ENTRY)) {
      return nextResolve(pathToFileURL(LOCAL_ECOSYSTEM_CORE_ENTRY).href, context);
    }
    if ((specifier.startsWith('./') || specifier.startsWith('../')) && specifier.endsWith('.js')) {
      const parentPath = context.parentURL ? fileURLToPath(context.parentURL) : process.cwd();
      if (!parentPath.includes('node_modules')) {
        const tsCandidate = path.resolve(path.dirname(parentPath), specifier.slice(0, -3) + '.ts');
        if (existsSync(tsCandidate)) {
          return nextResolve(pathToFileURL(tsCandidate).href, context);
        }
      }
    }
    if ((specifier.startsWith('./') || specifier.startsWith('../')) && !path.extname(specifier)) {
      const parentPath = context.parentURL ? fileURLToPath(context.parentURL) : process.cwd();
      if (!parentPath.includes('node_modules')) {
        const base = path.resolve(path.dirname(parentPath), specifier);
        for (const ext of ['.ts', '.tsx', '.js', '.mjs']) {
          if (existsSync(base + ext)) {
            return nextResolve(pathToFileURL(base + ext).href, context);
          }
        }
      }
    }
    return nextResolve(specifier, context);
  },
});
