import { registerHooks } from 'node:module';

const dependencyParent = new URL('../../90-依赖/package.json', import.meta.url).href;
registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context);
    } catch (error) {
      if (error.code !== 'ERR_MODULE_NOT_FOUND' || !/^(?:@[\w.-]+\/)?[\w-]/.test(specifier) || specifier.includes(':')) throw error;
      return nextResolve(specifier, { ...context, parentURL: dependencyParent });
    }
  },
});
